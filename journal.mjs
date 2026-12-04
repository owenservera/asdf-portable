import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
export const sha=x=>createHash('sha256').update(x).digest('hex');
export const journalRoot=path.join(root,'journal');
function clean(x){
 if(typeof x==='string')return x.replace(/(Bearer\s+)[^\s]+/gi,'$1[REDACTED]').replace(/((?:api[_-]?key|password|access[_-]?token|refresh[_-]?token|secret)\s*[:=]\s*["']?)[^\s"',;}]+/gi,'$1[REDACTED]').replace(/sk-[A-Za-z0-9_-]{16,}/g,'[REDACTED]');
 if(Array.isArray(x))return x.map(clean);
 if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,/^(authorization|password|token|secret|api[_-]?key|cookie|credentials)$/i.test(k)?'[REDACTED]':clean(v)]));
 return x;
}
export function journal({session,actor,source,dir=journalRoot}){
 for(const x of [session,actor,source])if(!/^[A-Za-z0-9-]{1,100}$/.test(x))throw Error('invalid journal identity');
 const stream=randomUUID(),folder=path.join(dir,session);
 fs.mkdirSync(folder,{recursive:true});
 const file=path.join(folder,actor+'-'+source+'-'+stream+'.jsonl');
 const fd=fs.openSync(file,'ax',0o600);let seq=0,prev=null,closed=false;
 function emit(type,data={},provenance='observed'){
  if(closed)throw Error('journal closed');
  const event={schema:'asdf.v2.event/1',id:randomUUID(),session,stream,actor,source,seq:++seq,at:new Date().toISOString(),monoNs:process.hrtime.bigint().toString(),type,provenance,data:clean(data),prev};
  event.hash=sha(JSON.stringify(event));prev=event.hash;
  fs.writeSync(fd,JSON.stringify(event)+'\n');fs.fsyncSync(fd);return event;
 }
 function close(){if(!closed){emit('stream.closed');fs.closeSync(fd);closed=true;}}
 emit('stream.opened',{pid:process.pid});return {emit,close,file};
}
export function verify(file){
 let prev=null,seq=0;const out=[];let raw=fs.readFileSync(file,'utf8');
 // A live writer can leave an incomplete last line during a concurrent read.
 if(!raw.endsWith('\n'))raw=raw.slice(0,raw.lastIndexOf('\n')+1);
 for(const line of raw.split('\n').filter(Boolean)){
  const e=JSON.parse(line),{hash,...body}=e;if(e.prev!==prev||e.seq!==++seq||sha(JSON.stringify(body))!==hash)throw Error('invalid chain '+file+':'+seq);
  prev=hash;out.push(e);
 }return out;
}
export function snapshot(dir=root){
 const out={};function visit(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){
  if(['journal','.git','node_modules'].includes(e.name)||e.isSymbolicLink())continue;
  const f=path.join(d,e.name);if(e.isDirectory())visit(f);else if(e.isFile()){
   const stat=fs.statSync(f);if(stat.size>16*1024*1024)continue;out[path.relative(dir,f)]={sha256:sha(fs.readFileSync(f)),bytes:stat.size};
  }
 }}visit(dir);return out;
}
export function watchProject(j,dir=root,ms=1000){
 let old=snapshot(dir);j.emit('workspace.baseline',old);
 function scan(){try{const next=snapshot(dir);for(const file of new Set([...Object.keys(old),...Object.keys(next)])){if(JSON.stringify(old[file])!==JSON.stringify(next[file]))j.emit('workspace.change',{file,before:old[file]??null,after:next[file]??null,attribution:'unknown unless correlated with tool receipt'});}old=next;}catch(e){j.emit('workspace.observation_error',{message:e.message});}}
 const timer=setInterval(scan,ms);return ()=>{clearInterval(timer);scan();};
}
export function readSession(session,dir=journalRoot){
 if(!/^[A-Za-z0-9-]{1,100}$/.test(session))throw Error('invalid session');
 const folder=path.join(dir,session);
 return fs.readdirSync(folder).filter(n=>n.endsWith('.jsonl')).flatMap(n=>verify(path.join(folder,n))).sort((a,b)=>a.at.localeCompare(b.at)||a.stream.localeCompare(b.stream)||a.seq-b.seq);
}
