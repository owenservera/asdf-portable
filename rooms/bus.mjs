// Super-bus (WO-15): one merged, ordered feed of every room, built on the endpoint inbox (no second inbox).
// Content stays in each room's owner-endpoint inbox.jsonl (written by the unchanged endpoint-daemon). The bus keeps only
// bus\index.jsonl: one row per room event {o?,room,s,h,t,from,op?,at?,ob,span?,dup?,abs?,gen?,thread_id?}. That makes bus_offset global,
// monotonic, contiguous and identical after a restart. Text is resolved from the inbox on read.
// Order: exact per room (room_seq). Across rooms: merged per ingest batch by journal `at` (ob=journal_at, else ob=ingest).
// A late event gets a later bus_offset. This is the order the bus accepted events, not proof of wall-clock causality.
// Dedup is bus-level on (room, from, op_id); `from` is self-declared until r006. No exactly-once claim.
// Doc 17 §5 scale fixes: persisted room_offsets for incremental inbox byte-offset ingestion, sparse bus_offset checkpoints
// (default stride 256) for seekable read(), and per-room lock sharding (bus\locks\<room>.lock) for non-contending room ops.
import fs from 'node:fs';
import path from 'node:path';
import {readSession,journalRoot} from '../journal.mjs';
import {Registry,endpointDir} from './registry.mjs';
import {defaultRoot,valid,OP_RE,sha,now,RoomsError,readJsonl,appendJsonl,withLock,withRoomLock,atomicWrite,readJson} from './lib.mjs';

const H=ev=>sha(JSON.stringify(ev)).slice(0,32);
const opOf=t=>OP_RE.exec(typeof t==='string'?t:'')?.[1]??null;
const DEDUP=new Set(['say','intro','topic','message','room.say','room.intro','room.topic']);
export const DEFAULT_TYPES=['say','intro','topic','message','room.say','room.intro','room.topic'];
export const DEFAULT_CHECKPOINT_STRIDE=256;

const isProviderType=t=>typeof t==='string'&&t.startsWith('provider.');
const shouldDedup=t=>DEDUP.has(t)||isProviderType(t);
const STATE_SCHEMA='asdf.bus.state/1';
const PROVIDER_PAYLOAD_KEYS=[
 'provider','profileId','tabId','windowId','documentId','sourceSequence','sourceGap','observedAt',
 'threadId','url','title','turn','turnEvidence','visible','coverage','messages','controls','threads',
 'error','eventId','storeSeq','storedAt','sourceDigest'
];

function extractThreadId(ev){
 const raw=ev?.thread_id??ev?.threadId??ev?.payload?.threadId??ev?.payload?.thread_id??null;
 return typeof raw==='string'&&raw.length>0?raw:null;
}
function extractOpId(ev,type){
 if(type==='say'||type==='intro'||type==='topic'||type==='room.say'||type==='room.intro'||type==='room.topic'){
  return opOf(ev.text)??(typeof ev.op_id==='string'&&ev.op_id?ev.op_id:null);
 }
 if(typeof ev.op_id==='string'&&ev.op_id)return ev.op_id;
 if(typeof ev.eventId==='string'&&ev.eventId)return ev.eventId;
 return null;
}
function extractProviderPayload(ev){
 if(ev?.payload!==undefined)return ev.payload;
 if(!isProviderType(ev?.type))return undefined;
 const out={};let any=false;
 for(const k of PROVIDER_PAYLOAD_KEYS){if(ev[k]!==undefined){out[k]=ev[k];any=true;}}
 return any?out:undefined;
}
function matchType(want,t){
 if(!want)return true;
 if(want.has(t))return true;
 for(const w of want)if(w.endsWith('.*')&&t.startsWith(w.slice(0,-1)))return true;
 return false;
}
function parseInboxSlice(buf,baseByteOffset,startSeq){
 const lastNl=buf.lastIndexOf(10);
 if(lastNl<0)return {events:[],fail:null,lastValidByte:baseByteOffset,prevLineStart:null,prevLineHash:null};
 const complete=buf.subarray(0,lastNl+1);
 const events=[];let pos=0,seq=startSeq,lineNum=0,fail=null;
 let lastValidByte=baseByteOffset,prevLineStart=null,prevLineHash=null;
 while(pos<complete.length){
  const nl=complete.indexOf(10,pos);
  const lineBuf=complete.subarray(pos,nl);
  const lineStr=lineBuf.toString('utf8');
  const nextPos=nl+1;
  lineNum++;
  let ev;
  try{ev=JSON.parse(lineStr);}
  catch{fail={reason:'inbox_corrupt',detail:{line:startSeq+lineNum,after_seq:startSeq+events.length}};break;}
  if(!Number.isSafeInteger(ev?.seq)){fail={reason:'malformed_event',detail:{line:startSeq+lineNum}};break;}
  if(ev.seq!==seq+1){fail={reason:'inbox_gap',detail:{expected:seq+1,got:ev.seq}};break;}
  seq=ev.seq;
  events.push(ev);
  prevLineStart=baseByteOffset+pos;
  prevLineHash=sha(lineBuf);
  lastValidByte=baseByteOffset+nextPos;
  pos=nextPos;
 }
 return {events,fail,lastValidByte,prevLineStart,prevLineHash};
}

export class Bus{
 constructor({root=defaultRoot,journalDir=journalRoot,checkpointStride=DEFAULT_CHECKPOINT_STRIDE}={}){
  this.root=path.resolve(root);this.journalDir=journalDir;this.registry=new Registry({root:this.root,journalDir});
  this.dir=path.join(this.root,'bus');this.indexFile=path.join(this.dir,'index.jsonl');
  this.stateFile=path.join(this.dir,'state.json');this.lock=path.join(this.dir,'bus.lock');
  this.checkpointStride=Number.isSafeInteger(checkpointStride)&&checkpointStride>=1?checkpointStride:DEFAULT_CHECKPOINT_STRIDE;
 }
 haltFile(room){return path.join(this.dir,'halt-'+room+'.json');}
 halted(room){return readJson(this.haltFile(room));}
 loadState(){return readJson(this.stateFile,null);}
 indexSize(){try{return fs.statSync(this.indexFile).size;}catch(e){if(e.code==='ENOENT')return 0;throw e;}}
 stateFresh(state){return !!(state&&state.schema===STATE_SCHEMA&&Number.isSafeInteger(state.index_bytes)&&state.index_bytes===this.indexSize());}

 clearHalt(room){
  if(!valid(room))throw new RoomsError('invalid','room must be an identifier');
  return withRoomLock(this.dir,room,()=>{
   const f=this.haltFile(room);if(!fs.existsSync(f))throw new RoomsError('no_halt','room is not halted: '+room);
   fs.renameSync(f,f+'.'+Date.now()+'.old');return {room_id:room,cleared:true};
  });
 }

 loadIndex(){
  const {rows}=readJsonl(this.indexFile),rooms=new Map(),dedup=new Set();let next=1;
  for(const r of rows){
   const st=rooms.get(r.room)??{last:0,hash:new Map(),generations:new Map(),dedup:new Set()};rooms.set(r.room,st);
   if(r.s!==st.last+1)throw new RoomsError('index_corrupt','room_seq not contiguous in index for '+r.room+' at '+r.s);
   st.last=r.s;st.hash.set(r.s,r.h);
   if(r.gen!==undefined)st.generations.set(r.thread_id??'',r.gen);
   if(r.o!==undefined){if(r.o!==next)throw new RoomsError('index_corrupt','bus_offset not contiguous at '+r.o+' (expected '+next+')');next++;}
   if(r.op&&r.o!==undefined&&shouldDedup(r.t)){dedup.add(r.room+'|'+r.from+'|'+r.op);st.dedup.add(r.from+'|'+r.op);}
  }
  return {rows,rooms,dedup,max:next-1};
 }

 // Read index.jsonl starting at a byte offset (for sparse checkpoint seek).
 readIndexSlice(startByte,expectedNextBusOffset){
  let fd;try{fd=fs.openSync(this.indexFile,'r');}catch(e){if(e.code==='ENOENT')return {rows:[],max:0};throw e;}
  try{
   const size=fs.fstatSync(fd).size;
   if(size<=startByte)return {rows:[],max:expectedNextBusOffset-1};
   const buf=Buffer.alloc(size-startByte);
   let got=0;while(got<buf.length){const n=fs.readSync(fd,buf,got,buf.length-got,startByte+got);if(n===0)break;got+=n;}
   const raw=buf.subarray(0,got).toString('utf8');
   const cut=raw.lastIndexOf('\n')+1,rows=[];let n=0,next=expectedNextBusOffset;
   for(const l of raw.slice(0,cut).split('\n')){
    if(!l)continue;n++;
    let r;try{r=JSON.parse(l);}catch{throw new RoomsError('corrupt','unparseable index line after offset '+startByte,{line:n});}
    if(r.o!==undefined){if(r.o!==next)throw new RoomsError('index_corrupt','bus_offset not contiguous at '+r.o+' (expected '+next+')');next++;}
    rows.push(r);
   }
   return {rows,max:next-1};
  }finally{fs.closeSync(fd);}
 }

 // Rebuild state.json (checkpoints + room_offsets index metadata) from index.jsonl when missing or stale.
 rebuildStateFromIndex(){
  let raw='';
  try{raw=fs.readFileSync(this.indexFile,'utf8');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const cut=raw.lastIndexOf('\n')+1;
  const indexBytes=Buffer.byteLength(raw.slice(0,cut));
  const lines=raw.slice(0,cut).split('\n');
  const rooms=new Map(),checkpoints=[];let next=1,bytePos=0;
  for(const l of lines){
   if(!l){bytePos+=1;continue;}
   const lineBytes=Buffer.byteLength(l)+1;
   let r;try{r=JSON.parse(l);}catch{throw new RoomsError('corrupt','unparseable line in '+this.indexFile);}
   const st=rooms.get(r.room)??{last:0,hash:new Map(),generations:new Map(),dedup:new Set()};
   if(r.s!==st.last+1)throw new RoomsError('index_corrupt','room_seq not contiguous in index for '+r.room+' at '+r.s);
   st.last=r.s;st.hash.set(r.s,r.h);
   if(r.gen!==undefined)st.generations.set(r.thread_id??'',r.gen);
   if(r.o!==undefined){
    if(r.o!==next)throw new RoomsError('index_corrupt','bus_offset not contiguous at '+r.o+' (expected '+next+')');
    if(r.o%this.checkpointStride===0)checkpoints.push({bus_offset:r.o,byte_offset:bytePos});
    next++;
   }
   if(r.op&&r.o!==undefined&&shouldDedup(r.t))st.dedup.add(r.from+'|'+r.op);
   rooms.set(r.room,st);
   bytePos+=lineBytes;
  }
  const prev=this.loadState();
  const roomOffsets={};
  for(const [roomId,st] of rooms){
   const old=prev?.room_offsets?.[roomId];
   const keepOffset=old&&old.last_seq===st.last;
   roomOffsets[roomId]={
    byte_offset:keepOffset?old.byte_offset:0,
    last_seq:st.last,
    prev_line_start:keepOffset?old.prev_line_start:null,
    prev_line_hash:keepOffset?old.prev_line_hash:null,
    mtime_ms:keepOffset?old.mtime_ms:null,
    open_utterances:keepOffset?(old.open_utterances??{}):{},
    generations:Object.fromEntries(st.generations),
    dedup:[...st.dedup]
   };
  }
  const state={
   schema:STATE_SCHEMA,
   bus_offset:next-1,
   index_bytes:indexBytes,
   checkpoint_stride:this.checkpointStride,
   checkpoints,
   room_offsets:roomOffsets
  };
  atomicWrite(this.stateFile,state);
  return {state,roomHashes:rooms};
 }

 // Source = the room owner's endpoint inbox. Only complete lines count. Stops at the first gap/duplicate/corrupt line and reports it.
 readInbox(room){
  const f=path.join(endpointDir(this.root,room.id,room.owner),'inbox.jsonl');
  let raw='';try{raw=fs.readFileSync(f,'utf8');}catch(e){if(e.code==='ENOENT')return {events:[]};throw e;}
  const lines=raw.slice(0,raw.lastIndexOf('\n')+1).split('\n').slice(0,-1),events=[];
  for(let i=0;i<lines.length;i++){
   let ev;try{ev=JSON.parse(lines[i]);}catch{return {events,fail:{reason:'inbox_corrupt',detail:{line:i+1,after_seq:events.length}}};}
   if(!Number.isSafeInteger(ev?.seq))return {events,fail:{reason:'malformed_event',detail:{line:i+1}}};
   if(ev.seq!==i+1)return {events,fail:{reason:'inbox_gap',detail:{expected:i+1,got:ev.seq}}};
   events.push(ev);
  }
  return {events};
 }

 // Incremental byte-offset inbox reader. Falls back to full read from byte 0 if truncated or anchor mismatches.
 readInboxIncremental(room,savedOffset,expectedLastSeq){
  const f=path.join(endpointDir(this.root,room.id,room.owner),'inbox.jsonl');
  let fd;try{fd=fs.openSync(f,'r');}catch(e){if(e.code==='ENOENT')return {fullScan:true,events:[],startSeq:0,fail:null,byteMeta:null,mtimeMs:null};throw e;}
  try{
   const stat=fs.fstatSync(fd);
   const canSeek=savedOffset&&savedOffset.last_seq===expectedLastSeq&&savedOffset.byte_offset>0&&savedOffset.prev_line_start!==null&&savedOffset.prev_line_hash;
   if(canSeek&&stat.size>=savedOffset.byte_offset){
    if(stat.size===savedOffset.byte_offset&&savedOffset.mtime_ms!==undefined&&stat.mtimeMs===savedOffset.mtime_ms){
     return {fullScan:false,skipped:true,events:[],startSeq:expectedLastSeq,fail:null,mtimeMs:stat.mtimeMs};
    }
    const anchorLen=savedOffset.byte_offset-savedOffset.prev_line_start;
    const anchorBuf=Buffer.alloc(anchorLen);
    let ag=0;while(ag<anchorLen){const n=fs.readSync(fd,anchorBuf,ag,anchorLen-ag,savedOffset.prev_line_start+ag);if(n===0)break;ag+=n;}
    const anchorOk=ag===anchorLen&&anchorBuf[anchorLen-1]===10&&sha(anchorBuf.subarray(0,anchorLen-1))===savedOffset.prev_line_hash;
    if(anchorOk){
     if(stat.size===savedOffset.byte_offset){
      return {fullScan:false,skipped:true,events:[],startSeq:expectedLastSeq,fail:null,mtimeMs:stat.mtimeMs};
     }
     const tailLen=stat.size-savedOffset.byte_offset;
     const tailBuf=Buffer.alloc(tailLen);
     let tg=0;while(tg<tailLen){const n=fs.readSync(fd,tailBuf,tg,tailLen-tg,savedOffset.byte_offset+tg);if(n===0)break;tg+=n;}
     const parsed=parseInboxSlice(tailBuf.subarray(0,tg),savedOffset.byte_offset,expectedLastSeq);
     return {
      fullScan:false,
      skipped:false,
      events:parsed.events,
      startSeq:expectedLastSeq,
      fail:parsed.fail,
      byteMeta:{
       byte_offset:parsed.lastValidByte,
       prev_line_start:parsed.prevLineStart??savedOffset.prev_line_start,
       prev_line_hash:parsed.prevLineHash??savedOffset.prev_line_hash
      },
      mtimeMs:stat.mtimeMs
     };
    }
   }
   // Full scan from byte 0 (first ingest, state absent, truncated inbox, or anchor mismatch).
   const fullBuf=Buffer.alloc(stat.size);
   let fg=0;while(fg<stat.size){const n=fs.readSync(fd,fullBuf,fg,stat.size-fg,fg);if(n===0)break;fg+=n;}
   const parsed=parseInboxSlice(fullBuf.subarray(0,fg),0,0);
   return {
    fullScan:true,
    skipped:false,
    events:parsed.events,
    startSeq:0,
    fail:parsed.fail,
    fullBuf:fullBuf.subarray(0,fg),
    mtimeMs:stat.mtimeMs
   };
  }finally{fs.closeSync(fd);}
 }

 times(room){
  try{const m=new Map();for(const r of readSession(room.id,this.journalDir))if(typeof r.type==='string'&&(r.type.startsWith('room.')||r.type.startsWith('provider.'))&&r.data?.seq)m.set(r.data.seq,r.at);return m;}
  catch{return new Map();}
 }

 classify(room,events,from,dedup,seedUtt=null,seedGen=null){
  const utt=new Map();
  if(seedUtt){for(const [k,v] of Object.entries(seedUtt))utt.set(k,{...v});}
  else{
   for(const ev of events.slice(0,from)){
    if(ev.type==='begin')utt.set(ev.utterance,{begin:ev.seq,op:null,n:0});
    else if(ev.type==='chunk'){const u=utt.get(ev.utterance);if(u&&u.n++===0)u.op=opOf(ev.text);}
    else if(ev.type==='end')utt.delete(ev.utterance);
   }
  }
  const genMap=new Map(seedGen?Object.entries(seedGen):[]);
  const rows=[],sourceEvents=[];let genHalt=null;
  for(const ev of events.slice(from)){
   const threadId=extractThreadId(ev);
   if(ev.generation!==undefined&&ev.generation!==null){
    if(!Number.isSafeInteger(ev.generation)||ev.generation<0){
     genHalt={reason:'invalid_generation',detail:{seq:ev.seq,generation:ev.generation}};break;
    }
    const gKey=threadId??'';
    const prevG=genMap.get(gKey);
    if(prevG!==undefined&&ev.generation<prevG){
     genHalt={reason:'stale_generation',detail:{seq:ev.seq,generation:ev.generation,min_generation:prevG}};break;
    }
    genMap.set(gKey,ev.generation);
   }
   const row={room:room.id,s:ev.seq,h:H(ev),t:ev.type,from:ev.actor};
   if(ev.generation!==undefined&&ev.generation!==null)row.gen=ev.generation;
   if(threadId!==null)row.thread_id=threadId;
   if(ev.type==='begin'){
    utt.set(ev.utterance,{begin:ev.seq,op:null,n:0});
    row.abs=1; // absorbed into the assembled message at `end`; keeps room_seq contiguous
   }else if(ev.type==='chunk'){
    const u=utt.get(ev.utterance);if(u&&u.n++===0)u.op=opOf(ev.text);
    row.abs=1;
   }else{
    let op=null;
    if(ev.type==='end'){
     const u=utt.get(ev.utterance);op=u?.op??null;
     row.t=ev.reason?'utterance.truncated':'message';row.span=[u?.begin??null,ev.seq];
     utt.delete(ev.utterance);
    }else{
     op=extractOpId(ev,ev.type);
    }
    if(op)row.op=op;
    if(op&&shouldDedup(row.t)){
     const k=room.id+'|'+row.from+'|'+op;
     if(dedup.has(k))row.dup=1;else dedup.add(k);
    }
   }
   rows.push(row);
   sourceEvents.push(ev);
  }
  return {rows,sourceEvents,genHalt,openUtterances:Object.fromEntries(utt),generations:Object.fromEntries(genMap)};
 }

 before(a,b){const x=a.at??'\ufffd',y=b.at??'\ufffd';return x<y?-1:x>y?1:a.room<b.room?-1:a.room>b.room?1:a.s-b.s;}

 // Phase 1 (per-room shard lock): reads only new inbox bytes, verifies, classifies, resolves journal times, writes per-room halt if needed.
 prepareRoomBatch(room,savedRoomState,roomHashMap){
  return withRoomLock(this.dir,room.id,()=>{
   const hm=this.halted(room.id);if(hm)return {roomId:room.id,halted:hm};
   const baseLastSeq=savedRoomState?.last_seq??0;
   const inc=this.readInboxIncremental(room,savedRoomState,baseLastSeq);
   if(inc.skipped){
    const updatedOffset=savedRoomState?{...savedRoomState,mtime_ms:inc.mtimeMs}:null;
    return {roomId:room.id,skipped:true,updatedOffset};
   }
   let halt=null,rows=[],newEvents=[],openUtt=savedRoomState?.open_utterances??{},gens=savedRoomState?.generations??{};
   const roomDedup=new Set((savedRoomState?.dedup??[]).map(k=>room.id+'|'+k));
   if(inc.fullScan){
    let hashes=roomHashMap;
    if(!hashes&&baseLastSeq>0){hashes=this.loadIndex().rooms.get(room.id)?.hash??new Map();}
    for(let s=1;s<=Math.min(baseLastSeq,inc.events.length);s++){
     if(H(inc.events[s-1])!==hashes.get(s)){halt={reason:'conflicting_event',detail:{seq:s}};break;}
    }
    if(!halt&&inc.events.length<baseLastSeq){
     halt=inc.fail??{reason:'inbox_behind_index',detail:{index_last:baseLastSeq,inbox_last:inc.events.length}};
    }
    if(!halt){
     const cls=this.classify(room,inc.events,baseLastSeq,roomDedup,null,gens);
     rows=cls.rows;newEvents=cls.sourceEvents;openUtt=cls.openUtterances;gens=cls.generations;
     halt=cls.genHalt??inc.fail??null;
    }
   }else{
    const cls=this.classify(room,inc.events,0,roomDedup,openUtt,gens);
    rows=cls.rows;newEvents=cls.sourceEvents;openUtt=cls.openUtterances;gens=cls.generations;
    halt=cls.genHalt??inc.fail??null;
   }
   if(rows.length){
    const t=this.times(room);
    for(let i=0;i<rows.length;i++){
     const r=rows[i],ev=newEvents[i],at=t.get(r.s);
     if(at){r.at=at;r.ob='journal_at';}
     else if(typeof ev?.at==='string'&&ev.at){r.at=ev.at;r.ob='event_at';}
     else r.ob='ingest';
    }
   }
   let newOffsetState=null;
   const acceptedLastSeq=baseLastSeq+rows.length;
   if(rows.length>0||(!savedRoomState&&acceptedLastSeq===0)){
    let byteOffset=savedRoomState?.byte_offset??0;
    let prevLineStart=savedRoomState?.prev_line_start??null;
    let prevLineHash=savedRoomState?.prev_line_hash??null;
    if(inc.fullScan){
     if(acceptedLastSeq>0&&inc.fullBuf){
      // Compute byte offset of the exact accepted prefix (first acceptedLastSeq lines).
      let pos=0,count=0,lStart=0,lHash=null;
      while(pos<inc.fullBuf.length&&count<acceptedLastSeq){
       const nl=inc.fullBuf.indexOf(10,pos);if(nl<0)break;
       lStart=pos;lHash=sha(inc.fullBuf.subarray(pos,nl));pos=nl+1;count++;
      }
      byteOffset=pos;prevLineStart=lStart;prevLineHash=lHash;
     }else{byteOffset=0;prevLineStart=null;prevLineHash=null;}
    }else if(inc.byteMeta){
     if(rows.length<inc.events.length&&inc.events.length>0){
      // Stopped early due to generation halt; advance byteOffset only up to accepted rows.
      const f=path.join(endpointDir(this.root,room.id,room.owner),'inbox.jsonl');
      const fd=fs.openSync(f,'r');
      try{
       const len=inc.byteMeta.byte_offset-(savedRoomState?.byte_offset??0);
       const buf=Buffer.alloc(len);let g=0;while(g<len){const n=fs.readSync(fd,buf,g,len-g,(savedRoomState?.byte_offset??0)+g);if(n===0)break;g+=n;}
       let pos=0,count=0,lStart=savedRoomState?.prev_line_start??null,lHash=savedRoomState?.prev_line_hash??null;
       const base=savedRoomState?.byte_offset??0;
       while(pos<g&&count<rows.length){
        const nl=buf.indexOf(10,pos);if(nl<0)break;
        lStart=base+pos;lHash=sha(buf.subarray(pos,nl));pos=nl+1;count++;
       }
       byteOffset=base+pos;prevLineStart=lStart;prevLineHash=lHash;
      }finally{fs.closeSync(fd);}
     }else{
      byteOffset=inc.byteMeta.byte_offset;prevLineStart=inc.byteMeta.prev_line_start;prevLineHash=inc.byteMeta.prev_line_hash;
     }
    }
    const dedupArr=[...roomDedup].map(k=>k.slice(room.id.length+1));
    newOffsetState={
     byte_offset:byteOffset,
     last_seq:acceptedLastSeq,
     prev_line_start:prevLineStart,
     prev_line_hash:prevLineHash,
     mtime_ms:inc.mtimeMs,
     open_utterances:openUtt,
     generations:gens,
     dedup:dedupArr
    };
   }
   if(halt){
    const m={room:room.id,at:now(),...halt,index_last:baseLastSeq};
    atomicWrite(this.haltFile(room.id),m);
    return {roomId:room.id,baseLastSeq,rows,newOffsetState,halted:m};
   }
   return {roomId:room.id,baseLastSeq,rows,newOffsetState};
  });
 }

 // Phase 2 (short global bus.lock): merge batches, assign bus_offset, append index.jsonl, update checkpoints & room_offsets.
 commitBatches(preparedList){
  return withLock(this.lock,()=>{
   let state=this.loadState();
   if(!this.stateFresh(state))state=this.rebuildStateFromIndex().state;
   let next=state.bus_offset+1;
   const batches=[],rep={appended:0,delivered:0,dup:0,absorbed:0,halted:[]};
   for(const p of preparedList){
    if(p.halted)rep.halted.push(p.halted);
    if(p.updatedOffset){
     const cur=state.room_offsets[p.roomId];
     if(cur&&cur.last_seq===p.updatedOffset.last_seq)state.room_offsets[p.roomId]=p.updatedOffset;
    }
    if(p.rows?.length){
     const curLast=state.room_offsets[p.roomId]?.last_seq??0;
     const freshRows=curLast>p.baseLastSeq?p.rows.filter(r=>r.s>curLast):p.rows;
     if(freshRows.length)batches.push({rows:freshRows,i:0});
    }
   }
   const out=[]; // k-way merge: per-room order is never reordered
   for(;;){let b=null;for(const q of batches){if(q.i>=q.rows.length)continue;if(!b||this.before(q.rows[q.i],b.rows[b.i])<0)b=q;}if(!b)break;out.push(b.rows[b.i++]);}
   for(const r of out){if(r.dup)rep.dup++;else if(r.abs)rep.absorbed++;else{r.o=next++;rep.delivered++;}}
   let stateDirty=false;
   if(out.length){
    const startOffset=state.index_bytes;
    let cursorByte=startOffset;
    for(const r of out){
     if(r.o!==undefined&&r.o%this.checkpointStride===0){
      state.checkpoints.push({bus_offset:r.o,byte_offset:cursorByte});
     }
     cursorByte+=Buffer.byteLength(JSON.stringify(r)+'\n');
    }
    const res=appendJsonl(this.indexFile,out);
    state.bus_offset=next-1;
    state.index_bytes=res.endOffset;
    stateDirty=true;
   }
   for(const p of preparedList){
    if(p.newOffsetState){
     const curLast=state.room_offsets[p.roomId]?.last_seq??0;
     if(p.newOffsetState.last_seq>=curLast){
      state.room_offsets[p.roomId]=p.newOffsetState;
      stateDirty=true;
     }
    }else if(p.updatedOffset){stateDirty=true;}
   }
   if(stateDirty)atomicWrite(this.stateFile,state);
   rep.appended=out.length;rep.bus_offset=next-1;return rep;
  });
 }

 ingest(){
  const reg=this.registry.load();
  let state=this.loadState(),roomHashes=null;
  if(!this.stateFresh(state)){
   const rebuilt=withLock(this.lock,()=>this.rebuildStateFromIndex());
   state=rebuilt.state;roomHashes=rebuilt.roomHashes;
  }
  const prepared=[];
  for(const room of reg.values()){
   prepared.push(this.prepareRoomBatch(room,state.room_offsets[room.id]??null,roomHashes?.get(room.id)?.hash??null));
  }
  return this.commitBatches(prepared);
 }

 // Ingest a single room under its shard lock, then merge under the short global lock.
 ingestRoom(roomId){
  if(!valid(roomId))throw new RoomsError('invalid','room must be an identifier');
  const room=this.registry.load().get(roomId);
  if(!room)throw new RoomsError('no_room','no such room: '+roomId);
  let state=this.loadState(),roomHashes=null;
  if(!this.stateFresh(state)){
   const rebuilt=withLock(this.lock,()=>this.rebuildStateFromIndex());
   state=rebuilt.state;roomHashes=rebuilt.roomHashes;
  }
  const batch=this.prepareRoomBatch(room,state.room_offsets[room.id]??null,roomHashes?.get(room.id)?.hash??null);
  return this.commitBatches([batch]);
 }

 textOf(r,ev,evs){
  if(r.t==='message'||r.t==='utterance.truncated')return evs.filter(e=>e.type==='chunk'&&e.utterance===ev.utterance&&e.seq<ev.seq).map(e=>e.text).join('');
  return typeof ev.text==='string'?ev.text:null;
 }

 seekCheckpoint(from){
  const state=this.loadState();
  if(!state||!Array.isArray(state.checkpoints)||!state.checkpoints.length)return {bus_offset:0,byte_offset:0};
  let lo=0,hi=state.checkpoints.length-1,best={bus_offset:0,byte_offset:0};
  while(lo<=hi){
   const mid=(lo+hi)>>1,cp=state.checkpoints[mid];
   if(cp.bus_offset<=from){best=cp;lo=mid+1;}else hi=mid-1;
  }
  return best;
 }

 // from = bus_offset cursor. roomFrom = {room: room_seq cursor}. A room whose cursor is ahead of the room, or whose inbox no longer matches
 // the index, is skipped and reported in halts; other rooms keep flowing. scanned_to is what a subscriber cursor may advance to.
 read({from=0,rooms=null,roomFrom={},actor=null,match=null,types=DEFAULT_TYPES,limit=Infinity}={}){
  const reg=this.registry.load();
  const state=this.loadState();
  let rows,max,roomLastFn;
  if(this.stateFresh(state)){
   max=state.bus_offset;
   if(from>max)throw new RoomsError('cursor_ahead','bus cursor '+from+' is ahead of bus max '+max,{max});
   roomLastFn=r=>state.room_offsets[r]?.last_seq??0;
   if(from===max){rows=[];}
   else{
    const cp=this.seekCheckpoint(from);
    const startBusOffset=cp.bus_offset===0?1:cp.bus_offset;
    rows=this.readIndexSlice(cp.byte_offset,startBusOffset).rows;
   }
  }else{
   const idx=this.loadIndex();
   max=idx.max;
   if(from>max)throw new RoomsError('cursor_ahead','bus cursor '+from+' is ahead of bus max '+max,{max});
   roomLastFn=r=>idx.rooms.get(r)?.last??0;
   rows=idx.rows;
  }
  const want=types==='all'?null:new Set(types),needle=match?String(match).toLowerCase():null;
  const inbox=new Map(),skip=new Map(),events=[];let scanned=from,full=true;
  for(const [r,c] of Object.entries(roomFrom)){const last=roomLastFn(r);if(c>last)skip.set(r,{reason:'cursor_ahead_of_room',detail:{cursor:c,room_last:last}});}
  for(const r of rows){
   if(r.o===undefined||r.o<=from)continue;
   if(events.length>=limit){full=false;break;}
   scanned=r.o;
   if((rooms&&!rooms.includes(r.room))||skip.has(r.room)||r.s<=(roomFrom[r.room]??0))continue;
   if(!matchType(want,r.t)||(actor&&r.from!==actor))continue;
   const room=reg.get(r.room);if(!room){skip.set(r.room,{reason:'room_not_in_registry',detail:{}});continue;}
   if(!inbox.has(r.room))inbox.set(r.room,this.readInbox(room).events);
   const evs=inbox.get(r.room),ev=evs[r.s-1];
   if(!ev||H(ev)!==r.h){skip.set(r.room,{reason:'inbox_changed_since_indexed',detail:{seq:r.s}});continue;}
   const text=this.textOf(r,ev,evs);
   if(needle&&!(text??'').toLowerCase().includes(needle))continue;
   const payload=extractProviderPayload(ev);
   events.push({
    bus_offset:r.o,
    room_id:r.room,
    room_seq:r.s,
    ...(r.gen!==undefined?{generation:r.gen}:{}),
    type:r.t,
    from:r.from,
    text,
    op_id:r.op??null,
    thread_id:r.thread_id??null,
    sha:r.h,
    at:r.at??null,
    order_basis:r.ob??null,
    ...(r.span?{span:r.span}:{}),
    ...(payload!==undefined?{payload}:{})
   });
  }
  if(full)scanned=max;
  const halts=[...skip].map(([room_id,x])=>({room_id,...x}));
  for(const room of reg.keys()){const m=this.halted(room);if(m&&!skip.has(room)&&(!rooms||rooms.includes(room)))halts.push({room_id:room,reason:m.reason,detail:m.detail});}
  return {events,scanned_to:scanned,bus_offset_max:max,halts};
 }

 cursorFile(name){return path.join(this.dir,'cursors',name+'.json');}
 loadCursor(name){if(!valid(name))throw new RoomsError('invalid','subscriber must be an identifier');return readJson(this.cursorFile(name),{bus_offset:0,rooms:{}});}
 saveCursor(name,c){atomicWrite(this.cursorFile(name),{...c,updated_at:now(),identity:'self-declared'});}
 status(){
  const state=this.loadState();
  if(this.stateFresh(state)){
   return {bus_offset:state.bus_offset,rooms:[...this.registry.load().values()].map(r=>({room_id:r.id,state:r.state,room_seq:state.room_offsets[r.id]?.last_seq??0,halted:this.halted(r.id)}))};
  }
  const idx=this.loadIndex();
  return {bus_offset:idx.max,rooms:[...this.registry.load().values()].map(r=>({room_id:r.id,state:r.state,room_seq:idx.rooms.get(r.id)?.last??0,halted:this.halted(r.id)}))};
 }
}
