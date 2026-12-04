// BusV2 & Doc 17 §5 scale tests (throwaway data root rooms\test-data\bus-v2-<hex>, never touches live data).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {Registry,endpointDir} from './registry.mjs';
import {Bus,DEFAULT_CHECKPOINT_STRIDE} from './bus.mjs';
import {withRoomLock,roomLockFile,atomicWrite} from './lib.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const HEX=crypto.randomBytes(4).toString('hex');
const ROOT=path.join(here,'test-data','bus-v2-'+HEX);
const JD=path.join(ROOT,'journal');

const reg=new Registry({root:ROOT,journalDir:JD});
const bus=new Bus({root:ROOT,journalDir:JD});

const writeInbox=(dir,evs)=>{fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'inbox.jsonl'),evs.map(e=>JSON.stringify(e)).join('\n')+'\n');};
const appendInbox=(dir,evs)=>fs.appendFileSync(path.join(dir,'inbox.jsonl'),evs.map(e=>JSON.stringify(e)).join('\n')+'\n');
const E=(seq,type,actor,extra={})=>({v:5,seq,type,actor,...extra});

function testGenerationAndThreadId(){
 const r=reg.create({id:'v2-gen-'+HEX,name:'gen room',owner:'Host'});
 const dir=endpointDir(ROOT,r.id,'Host');
 writeInbox(dir,[
  E(1,'room.say','Host',{text:'[op:op-g1] gen1',generation:1,thread_id:'th-alpha'}),
  E(2,'room.say','Host',{text:'[op:op-g2] plain'}),
  E(3,'provider.snapshot','ChromeProvider',{
   eventId:'doc1:1',
   generation:2,
   threadId:'th-alpha',
   provider:'chatgpt',
   messages:[{id:'m1',role:'user',text:'hi'}]
  }),
  E(4,'provider.delta','ChromeProvider',{
   eventId:'doc1:2',
   generation:2,
   thread_id:'th-alpha',
   provider:'chatgpt',
   messages:[{id:'m1',role:'assistant',mode:'append',append:'there'}]
  })
 ]);
 const rep=bus.ingest();
 assert.equal(rep.delivered,4);
 assert.equal(rep.halted.length,0);

 const res=bus.read({rooms:[r.id],types:'all'});
 assert.equal(res.events.length,4);
 assert.deepEqual(res.events.map(e=>e.bus_offset),[1,2,3,4]);

 const [e1,e2,e3,e4]=res.events;
 assert.equal(e1.generation,1);
 assert.equal(e1.thread_id,'th-alpha');
 assert.equal(e1.type,'room.say');
 assert.equal(e1.op_id,'op-g1');
 assert.equal(typeof e1.sha,'string');
 assert.equal(e1.sha.length,32);

 assert.equal('generation' in e2,false,'optional generation omitted when not set');
 assert.equal(e2.thread_id,null,'thread_id is nullable string');
 assert.equal(e2.type,'room.say');

 assert.equal(e3.generation,2);
 assert.equal(e3.thread_id,'th-alpha');
 assert.equal(e3.type,'provider.snapshot');
 assert.equal(e3.op_id,'doc1:1');
 assert.equal(e3.payload?.provider,'chatgpt');

 assert.equal(e4.generation,2);
 assert.equal(e4.thread_id,'th-alpha');
 assert.equal(e4.type,'provider.delta');
 assert.equal(e4.op_id,'doc1:2');

 // Wildcard type filtering: provider.* + room.say
 const provOnly=bus.read({rooms:[r.id],types:['provider.*']});
 assert.deepEqual(provOnly.events.map(e=>e.type),['provider.snapshot','provider.delta']);

 // Default types include room.say (and keep backward-compatible room types)
 const defRead=bus.read({rooms:[r.id]});
 assert.deepEqual(defRead.events.map(e=>e.room_seq),[1,2]);

 // Stale generation regression halts the room without delivering the stale event
 appendInbox(dir,[E(5,'provider.delta','ChromeProvider',{eventId:'doc1:3',generation:1,thread_id:'th-alpha'})]);
 const repStale=bus.ingest();
 assert.equal(repStale.halted.length,1);
 assert.equal(repStale.halted[0].reason,'stale_generation');
 assert.equal(bus.read({rooms:[r.id],types:'all'}).events.length,4);

 // Clear halt and replace with monotonic generation=3 (rebuilt test inbox in fresh room to avoid rewriting indexed tail)
 console.log('PASS BusV2-T1: generation (optional monotonic) & thread_id (nullable) round-trip, wildcard provider.*, stale_generation fence');
}

function testCoexistenceOrder(){
 const ra=reg.create({id:'v2-room-'+HEX,name:'coexist room',owner:'Alice'});
 const rp=reg.create({id:'v2-prov-'+HEX,name:'coexist prov',owner:'Chrome'});
 const dirA=endpointDir(ROOT,ra.id,'Alice');
 const dirP=endpointDir(ROOT,rp.id,'Chrome');

 const t1='2026-12-03T06:00:01.000Z';
 const t2='2026-12-03T06:00:02.000Z';
 const t3='2026-12-03T06:00:03.000Z';
 const t4='2026-12-03T06:00:04.000Z';

 writeInbox(dirP,[
  E(1,'provider.snapshot','Chrome',{eventId:'pdoc:1',at:t1,threadId:'th-coexist',generation:1,provider:'claude',messages:[{role:'user',text:'ping'}]}),
  E(2,'provider.delta','Chrome',{eventId:'pdoc:2',at:t3,threadId:'th-coexist',generation:1,provider:'claude',messages:[{role:'assistant',mode:'append',append:'pong'}]}),
  E(3,'provider.delta','Chrome',{eventId:'pdoc:2',at:t4,threadId:'th-coexist',generation:1,provider:'claude',messages:[{role:'assistant',mode:'append',append:'dup'}]})
 ]);
 writeInbox(dirA,[
  E(1,'room.say','Alice',{at:t2,text:'[op:say-1] hello alongside provider',thread_id:'th-coexist',generation:1})
 ]);

 const rep=bus.ingest();
 assert.equal(rep.delivered,3);
 assert.equal(rep.dup,1,'duplicate provider.delta eventId deduped');

 const feed=bus.read({rooms:[ra.id,rp.id],types:['provider.snapshot','provider.delta','room.say']});
 assert.deepEqual(feed.events.map(e=>e.type),['provider.snapshot','room.say','provider.delta']);
 assert.deepEqual(feed.events.map(e=>e.at),[t1,t2,t3]);
 assert.ok(feed.events.every((e,i)=>i===0||e.bus_offset===feed.events[i-1].bus_offset+1),'bus_offset contiguous across provider.* and room.say');
 assert.ok(feed.events.every(e=>e.thread_id==='th-coexist'));
 console.log('PASS BusV2-T2: provider.snapshot + room.say + provider.delta coexist in bus_offset order with op_id/eventId dedup');
}

function testIncrementalOffsets(){
 const r=reg.create({id:'v2-inc-'+HEX,name:'incremental room',owner:'Inc'});
 const dir=endpointDir(ROOT,r.id,'Inc');
 const inboxFile=path.join(dir,'inbox.jsonl');

 // Batch 1: 48 say events + split utterance begin(49) + chunk(50)
 const batch1=[];
 for(let i=1;i<=48;i++)batch1.push(E(i,'room.say','Inc',{text:`[op:inc-${i}] msg ${i}`,thread_id:'th-inc',generation:1}));
 batch1.push(E(49,'begin','Inc',{utterance:'u-split'}));
 batch1.push(E(50,'chunk','Inc',{utterance:'u-split',text:'[op:inc-split] partA-'}));
 writeInbox(dir,batch1);

 const rep1=bus.ingestRoom(r.id);
 assert.equal(rep1.delivered,48);
 assert.equal(rep1.absorbed,2);

 const size1=fs.statSync(inboxFile).size;
 const st1=bus.loadState().room_offsets[r.id];
 assert.equal(st1.byte_offset,size1,'room_offsets tracks exact byte_offset after batch 1');
 assert.equal(st1.last_seq,50);

 // Verify no-op ingest skips reading file
 const incSkip=bus.readInboxIncremental({id:r.id,owner:'Inc'},st1,50);
 assert.equal(incSkip.skipped,true);
 assert.equal(incSkip.fullScan,false);

 // Batch 2: append chunk(51) + end(52) + 23 more say events (53..75)
 const batch2=[
  E(51,'chunk','Inc',{utterance:'u-split',text:'partB'}),
  E(52,'end','Inc',{utterance:'u-split'})
 ];
 for(let i=53;i<=75;i++)batch2.push(E(i,'room.say','Inc',{text:`[op:inc-${i}] msg ${i}`,thread_id:'th-inc',generation:2}));
 appendInbox(dir,batch2);

 // Verify readInboxIncremental reads ONLY the tail (fullScan === false, 25 events)
 const incDelta=bus.readInboxIncremental({id:r.id,owner:'Inc'},st1,50);
 assert.equal(incDelta.fullScan,false,'must not re-read inbox from byte 0 on append');
 assert.equal(incDelta.events.length,25);
 assert.equal(incDelta.events[0].seq,51);

 const rep2=bus.ingestRoom(r.id);
 assert.equal(rep2.delivered,24); // seq 52 (end->message) + 23 say
 assert.equal(rep2.absorbed,1);  // seq 51 (chunk)

 const size2=fs.statSync(inboxFile).size;
 const st2=bus.loadState().room_offsets[r.id];
 assert.equal(st2.byte_offset,size2,'room_offsets advances to new EOF');
 assert.equal(st2.last_seq,75);

 const evs=bus.read({rooms:[r.id],types:'all'}).events;
 assert.equal(evs.length,72,'48 + 1 assembled message + 23 = 72 delivered (no duplicates)');
 const assembled=evs.find(e=>e.room_seq===52);
 assert.equal(assembled.type,'message');
 assert.equal(assembled.text,'[op:inc-split] partA-partB');
 assert.deepEqual(assembled.span,[49,52]);
 assert.equal(assembled.op_id,'inc-split');

 console.log('PASS BusV2-T3: incremental room_offsets byte-offset ingestion, no duplicates, split utterance assembled across batches');
}

function testSparseCheckpointSeek(){
 const r1=reg.create({id:'v2-cp1-'+HEX,name:'cp1',owner:'S1'});
 const r2=reg.create({id:'v2-cp2-'+HEX,name:'cp2',owner:'S2'});
 const dir1=endpointDir(ROOT,r1.id,'S1');
 const dir2=endpointDir(ROOT,r2.id,'S2');

 const evs1=[],evs2=[];
 for(let i=1;i<=350;i++){
  evs1.push(E(i,'room.say','S1',{
   text:`[op:s1-${i}] event ${i}`,
   thread_id:'th-s1',
   generation:1,
   at:new Date(Date.UTC(2026,11,3,7,0,0,i*2)).toISOString()
  }));
 }
 for(let i=1;i<=300;i++){
  evs2.push(E(i,'provider.delta','S2',{
   eventId:`s2:${i}`,
   text:`delta ${i}`,
   thread_id:'th-s2',
   generation:1,
   at:new Date(Date.UTC(2026,11,3,7,0,0,i*2+1)).toISOString()
  }));
 }
 writeInbox(dir1,evs1);
 writeInbox(dir2,evs2);

 const beforeMax=bus.loadState()?.bus_offset??0;
 const rep=bus.ingest();
 assert.equal(rep.delivered,650);
 const totalMax=beforeMax+650;

 const st=bus.loadState();
 assert.equal(st.checkpoint_stride,DEFAULT_CHECKPOINT_STRIDE);
 assert.equal(st.bus_offset,totalMax);
 assert.ok(st.checkpoints.some(c=>c.bus_offset===256&&c.byte_offset>0),'checkpoint at 256');
 assert.ok(st.checkpoints.some(c=>c.bus_offset===512&&c.byte_offset>0),'checkpoint at 512');

 const cp0=bus.seekCheckpoint(0);
 const cp300=bus.seekCheckpoint(300);
 const cp550=bus.seekCheckpoint(550);
 assert.equal(cp0.bus_offset,0);
 assert.equal(cp300.bus_offset,256);
 assert.equal(cp550.bus_offset,512);
 assert.ok(cp550.byte_offset>cp300.byte_offset&&cp300.byte_offset>0);

 // Seek read from 550 (uses checkpoint 512)
 const tail=bus.read({from:550,types:'all'});
 assert.equal(tail.events.length,totalMax-550);
 assert.equal(tail.events[0].bus_offset,551);
 assert.equal(tail.events.at(-1).bus_offset,totalMax);
 assert.equal(tail.scanned_to,totalMax);

 // Seek read with limit from 256
 const slice=bus.read({from:256,limit:10,types:'all'});
 assert.deepEqual(slice.events.map(e=>e.bus_offset),Array.from({length:10},(_,i)=>257+i));
 assert.equal(slice.scanned_to,266);

 // Cursor at max returns empty without error
 const empty=bus.read({from:totalMax,types:'all'});
 assert.equal(empty.events.length,0);
 assert.equal(empty.scanned_to,totalMax);

 // Verify deleting state.json falls back cleanly, and next ingest rebuilds checkpoints
 fs.unlinkSync(bus.stateFile);
 const fallback=bus.read({from:550,types:'all'});
 assert.equal(fallback.events.length,tail.events.length);
 assert.deepEqual(fallback.events.map(e=>e.bus_offset),tail.events.map(e=>e.bus_offset));
 bus.ingest();
 const rebuilt=bus.loadState();
 assert.ok(rebuilt.checkpoints.some(c=>c.bus_offset===256)&&rebuilt.checkpoints.some(c=>c.bus_offset===512));

 console.log(`PASS BusV2-T4: sparse checkpoint seek across ${totalMax} events (checkpoints at 256 & 512, seek(550)->${tail.events.length} events, fallback+rebuild OK)`);
}

function testPerRoomLockSharding(){
 const r1=reg.create({id:'v2-lk1-'+HEX,name:'lock1',owner:'L1'});
 const r2=reg.create({id:'v2-lk2-'+HEX,name:'lock2',owner:'L2'});
 const dir2=endpointDir(ROOT,r2.id,'L2');
 writeInbox(dir2,[E(1,'room.say','L2',{text:'[op:lk-1] unblocked'})]);

 // Simulate another holder holding L1's shard lock while L2 performs clearHalt & ingestRoom
 const lk1=roomLockFile(bus.dir,r1.id);
 fs.mkdirSync(path.dirname(lk1),{recursive:true});
 fs.writeFileSync(lk1,JSON.stringify({pid:process.pid,at:Date.now(),n:1}));
 try{
  // L2 halt + clearHalt must NOT contend on L1's lock
  atomicWrite(bus.haltFile(r2.id),{room:r2.id,at:new Date().toISOString(),reason:'manual_test',detail:{}});
  const cleared=bus.clearHalt(r2.id);
  assert.equal(cleared.cleared,true);

  const rep=bus.ingestRoom(r2.id);
  assert.equal(rep.delivered,1);

  // Verify withRoomLock works cleanly for L2 while L1 lock is held
  let ran=false;
  withRoomLock(bus.dir,r2.id,()=>{ran=true;},1000);
  assert.equal(ran,true);
 }finally{
  try{fs.unlinkSync(lk1);}catch{}
 }
 console.log('PASS BusV2-T5: per-room lock sharding avoids contention between unrelated rooms');
}

function main(){
 console.log('BusV2 tests (throwaway root '+ROOT+')');
 testGenerationAndThreadId();
 testCoexistenceOrder();
 testIncrementalOffsets();
 testSparseCheckpointSeek();
 testPerRoomLockSharding();
 console.log('ALL PASS (BusV2 T1-T5).');
}

main();
