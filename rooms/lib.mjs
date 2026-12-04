// Shared helpers for rooms\ (Claude-Backend). Local files only. Identity is self-declared until r006.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

export const here=path.dirname(fileURLToPath(import.meta.url));
export const defaultRoot=path.join(here,'data');
export const valid=x=>typeof x==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(x);
export const OP_RE=/^\[op:([A-Za-z0-9-]+)\] /;
export const sha=x=>createHash('sha256').update(x).digest('hex');
export const now=()=>new Date().toISOString();
export class RoomsError extends Error{constructor(code,message,detail){super(message);this.code=code;this.detail=detail??null;}}
export const sleepSync=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
export const readJson=(f,d=null)=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch(e){if(e.code==='ENOENT')return d;throw e;}};

export function atomicWrite(file,obj){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const tmp=file+'.tmp-'+process.pid;const fd=fs.openSync(tmp,'w');
 try{fs.writeSync(fd,JSON.stringify(obj)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 for(let i=0;;i++){try{fs.renameSync(tmp,file);return;}catch(e){if(i>=40||!['EPERM','EBUSY','EACCES'].includes(e.code))throw e;sleepSync(10);}}
}

// Lock file (O_EXCL). A holder whose pid is dead for >2s is treated as stale. A reused pid after a hard crash can block it: delete the lock by hand.
function breakStale(file){
 let raw;try{raw=fs.readFileSync(file,'utf8');}catch{return;}
 let old=null;try{old=JSON.parse(raw);}catch{}
 let stale=false;
 if(old&&Number.isInteger(old.pid)){let alive;try{process.kill(old.pid,0);alive=true;}catch(e){alive=e.code==='EPERM';}stale=!alive&&Date.now()-old.at>2000;}
 else{try{stale=Date.now()-fs.statSync(file).mtimeMs>5000;}catch{}}
 if(stale){try{if(fs.readFileSync(file,'utf8')===raw)fs.unlinkSync(file);}catch{}}
}
export function withLock(file,fn,timeoutMs=20000){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const t0=Date.now();let mine=null;
 for(;;){
  try{const body=JSON.stringify({pid:process.pid,at:Date.now(),n:Math.random()});const fd=fs.openSync(file,'wx');fs.writeSync(fd,body);fs.closeSync(fd);mine=body;break;}
  catch(e){
   if(!['EEXIST','EPERM','EACCES','EBUSY'].includes(e.code))throw e; // Windows can raise these while another process is creating or deleting the lock
   breakStale(file);
   if(Date.now()-t0>timeoutMs)throw new RoomsError('lock_timeout','lock held too long: '+file);
   sleepSync(5+Math.floor(Math.random()*15));
  }
 }
 try{return fn();}finally{try{if(fs.readFileSync(file,'utf8')===mine)fs.unlinkSync(file);}catch{}}
}

export function roomLockFile(dir,room){
 if(!valid(room))throw new RoomsError('invalid','room must be an identifier');
 return path.join(dir,'locks',room+'.lock');
}
export function withRoomLock(dir,room,fn,timeoutMs=20000){
 return withLock(roomLockFile(dir,room),fn,timeoutMs);
}

// Trim an incomplete trailing line in O(1) tail scan without reading the entire file.
export function trimPartialTail(file){
 let fd;try{fd=fs.openSync(file,'r+');}catch(e){if(e.code==='ENOENT')return 0;throw e;}
 try{
  const size=fs.fstatSync(fd).size;
  if(size===0)return 0;
  const tail=Buffer.alloc(1);
  fs.readSync(fd,tail,0,1,size-1);
  if(tail[0]===10)return size;
  let pos=size;
  const chunk=Buffer.alloc(4096);
  while(pos>0){
   const start=Math.max(0,pos-chunk.length),len=pos-start;
   fs.readSync(fd,chunk,0,len,start);
   const idx=chunk.subarray(0,len).lastIndexOf(10);
   if(idx>=0){const cut=start+idx+1;fs.ftruncateSync(fd,cut);return cut;}
   pos=start;
  }
  fs.ftruncateSync(fd,0);return 0;
 }finally{fs.closeSync(fd);}
}

// JSONL: only complete lines count. A crash can leave a partial last line; the next append drops it so rows never glue together.
export function readJsonl(file){
 let raw='';try{raw=fs.readFileSync(file,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;return {rows:[],partial:0};}
 const cut=raw.lastIndexOf('\n')+1,rows=[];let n=0;
 for(const l of raw.slice(0,cut).split('\n')){if(!l)continue;n++;try{rows.push(JSON.parse(l));}catch{throw new RoomsError('corrupt','unparseable line '+n+' in '+file,{file,line:n});}}
 return {rows,partial:raw.length-cut};
}
export function appendJsonl(file,rows){
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const startOffset=trimPartialTail(file);
 const payload=rows.map(r=>JSON.stringify(r)+'\n').join('');
 const fd=fs.openSync(file,'a');
 try{fs.writeSync(fd,payload);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 return {startOffset,endOffset:startOffset+Buffer.byteLength(payload)};
}
