import fs from 'node:fs';
import path from 'node:path';
import {validateConfig} from './config.mjs';
const own=(obj,key)=>obj!==null&&typeof obj==='object'&&Object.hasOwn(obj,key)?obj[key]:undefined;
const get=(obj,field)=>field?.split('.').reduce(own,obj);
const safe=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,95}$/.test(x)?x:null;
const stamp=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT/.test(x)&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
function readTail(root,file,max) {
  const base=fs.realpathSync(root);
  let cur=base;
  for(const part of file.split(/[\\/]/)) {
    cur=path.join(cur,part);
    if(fs.lstatSync(cur).isSymbolicLink()) throw Error('unsafe-link');
  }
  const rel=path.relative(base,fs.realpathSync(cur));
  if(rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel)) throw Error('unsafe-path');
  if(!fs.lstatSync(cur).isFile()) throw Error('not-regular');
  const fd=fs.openSync(cur,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
  try {
    const st=fs.fstatSync(fd);if(!st.isFile()) throw Error('not-regular');
    const start=Math.max(0,st.size-max);
    const buf=Buffer.alloc(st.size-start);
    const n=fs.readSync(fd,buf,0,buf.length,start);
    const later=fs.fstatSync(fd);
    const changed=st.size!==later.size||st.mtimeMs!==later.mtimeMs;
    let lines=buf.subarray(0,n).toString('utf8').split('\n');
    if(start>0) lines.shift(); // conservative: drop potentially partial first line
    lines.pop(); // only newline-terminated records
    return {lines,bytes:n,changed,mtime:new Date(st.mtimeMs).toISOString(),truncated:start>0};
  } finally {fs.closeSync(fd);}
}
export function snapshot(c,{configFile,now=Date.now()}={}) {
  validateConfig(c);
  const dir=path.dirname(path.resolve(configFile??'asdf.config.json'));
  const actors=new Map(),sources=[];
  const bound=c.visibility.maxBytesPerSource;
  for(const s of c.visibility.sources) {
    const src={id:s.id,state:'unknown',bytes:0,accepted:0,rejected:0,latest:null,changed:false,truncated:false};
    sources.push(src);
    try {
      const r=readTail(s.allowExternal?s.root:dir,s.file,bound);
      Object.assign(src,{bytes:r.bytes,changed:r.changed,truncated:r.truncated,modified:r.mtime});
      for(const line of r.lines) {
        if(!line.trim()) continue;
        let row; try{row=JSON.parse(line);}catch{src.rejected++;continue;}
        const at=stamp(get(row,s.fields.at)),kind=safe(get(row,s.fields.kind));
        if(!at||!kind||Date.parse(at)>now+60000) {src.rejected++;continue;}
        const actor=safe(get(row,s.fields.actor))??s.actor??null;
        const event={actor,kind,task:safe(get(row,s.fields.task)),status:safe(get(row,s.fields.status)),at,source:s.id};
        src.accepted++;
        if(!src.latest||at>src.latest.at) src.latest=event;
        if(actor) {
          const prev=actors.get(actor);
          if(!prev||at>prev.at) actors.set(actor,event);
        }
      }
      src.state=src.latest?(now-Date.parse(src.latest.at)>c.visibility.staleAfterSeconds*1000?'stale':'recent'):'no-observation';
    } catch(e) {
      src.state=e.code==='ENOENT'?'missing':e.message.startsWith('unsafe-')||e.message==='not-regular'?'blocked':'unreadable';
    }
  }
  return {schema:'asdf.visibility/1',observedAt:new Date(now).toISOString(),mode:'passive',transport:c.transport.mode,transportHealth:'not-probed',sources,actors:[...actors.values()].sort((a,b)=>a.actor.localeCompare(b.actor)).map(a=>({...a,freshness:now-Date.parse(a.at)>c.visibility.staleAfterSeconds*1000?'stale':'recent'})),totalBytes:sources.reduce((n,s)=>n+s.bytes,0),livePresence:'not-verified'};
}
const esc=x=>String(x??'—').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function renderReport(s) {
  const rows=(items,fields)=>items.map(x=>'<tr>'+fields.map(f=>'<td>'+esc(x[f])+'</td>').join('')+'</tr>').join('');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>ASDF visibility</title><style>body{background:#101820;color:#e7eef2;font:16px system-ui;margin:2rem;line-height:1.5}main{max-width:1100px;margin:auto}h1{font-size:2rem}section{background:#1a2836;border:1px solid #415568;border-radius:12px;padding:1rem;margin:1rem 0;overflow:auto}table{border-collapse:collapse;width:100%;text-align:left}th,td{padding:.6rem;border-bottom:1px solid #415568}small{color:#b7c8d5}</style><main><h1>ASDF · Visibility</h1><p>Passive snapshot · '+esc(s.observedAt)+'</p><section><h2>Configuration & transport</h2><p>Route: '+esc(s.transport)+' · Health: '+esc(s.transportHealth)+' · Bytes read: '+esc(s.totalBytes)+'</p><small>Observations are historical, not proof of active agents. No network or execution performed.</small></section><section><h2>Last observed activity</h2><table><thead><tr><th>Actor</th><th>Event</th><th>Task</th><th>Status</th><th>Last seen</th><th>Freshness</th></tr></thead><tbody>'+rows(s.actors,['actor','kind','task','status','at','freshness'])+'</tbody></table></section><section><h2>Source coverage</h2><table><thead><tr><th>Source</th><th>State</th><th>Bytes</th><th>Accepted</th><th>Rejected</th><th>Changed during read</th></tr></thead><tbody>'+rows(s.sources,['id','state','bytes','accepted','rejected','changed'])+'</tbody></table></section></main></html>';
}
