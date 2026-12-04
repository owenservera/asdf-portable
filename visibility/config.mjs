import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_SCHEMA = 'asdf.config/1';
const id = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const fields = new Set(['actor','kind','task','status','at']);
const keys = (obj, allowed, label) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !allowed.includes(k))) throw Error('Invalid '+label+' fields');
};
const int = (n, min, max, label) => { if (!Number.isSafeInteger(n) || n<min || n>max) throw Error('Invalid '+label); };
const token = (x, label) => { if (typeof x !== 'string' || !id.test(x)) throw Error('Invalid '+label); };
export function defaultConfig() {
  return {schema:CONFIG_SCHEMA, transport:{mode:'pipe'}, visibility:{maxBytesPerSource:65536, staleAfterSeconds:300, sources:[]}};
}
export function validateConfig(c) {
  keys(c,['schema','transport','visibility'],'config');
  if(c.schema!==CONFIG_SCHEMA) throw Error('Unsupported configuration schema');
  keys(c.transport,['mode','host','user','port'],'transport');
  const t=c.transport;
  if(t.mode==='pipe') {
    if(Object.keys(t).length!==1) throw Error('Pipe transport requires no remote settings');
  } else if(t.mode==='tailscale') {
    // Accept only explicit MagicDNS FQDN or Tailscale CGNAT IPv4; never arbitrary SSH options.
    if(typeof t.host!=='string' || t.host.length>253 || !(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/i.test(t.host) || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.(?:\d{1,2}|1\d\d|2[0-4]\d|25[0-5])\.(?:\d{1,2}|1\d\d|2[0-4]\d|25[0-5])$/.test(t.host))) throw Error('Use a Tailscale MagicDNS .ts.net name or tailnet IPv4');
    if(typeof t.user!=='string' || !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(t.user)) throw Error('Invalid SSH user');
    if(t.port!==undefined) int(t.port,1,65535,'SSH port');
  } else throw Error('Unknown transport mode');
  keys(c.visibility,['maxBytesPerSource','staleAfterSeconds','sources'],'visibility');
  const v=c.visibility;
  int(v.maxBytesPerSource,512,262144,'maxBytesPerSource');
  int(v.staleAfterSeconds,1,86400,'staleAfterSeconds');
  if(!Array.isArray(v.sources)||v.sources.length>16) throw Error('Use at most 16 sources');
  const seen=new Set();
  for(const s of v.sources) {
    keys(s,['id','root','allowExternal','file','format','fields','actor'],'source');
    token(s.id,'source id');
    if(seen.has(s.id)) throw Error('Duplicate source id'); seen.add(s.id);
    if(typeof s.root!=='string'||!s.root||s.root.length>1024||s.root.includes('\0')) throw Error('Invalid source root');
    if(typeof s.allowExternal!=='boolean') throw Error('allowExternal must be boolean');
    if(!s.allowExternal && s.root!=='.') throw Error('External root requires explicit allowExternal');
    if(s.allowExternal && !path.isAbsolute(s.root)) throw Error('External root must be absolute');
    if(typeof s.file!=='string'||s.file.length>1024||!s.file||s.file.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'||p.includes(':')||p.includes('\0'))) throw Error('Source file must be a safe relative path');
    if(s.format!=='jsonl') throw Error('Only JSONL is supported');
    keys(s.fields,[...fields],'projection');
    if(!s.fields.kind || !s.fields.at) throw Error('Projection requires kind and at');
    for(const k of Object.keys(s.fields)) {
      const f=s.fields[k];
      if(typeof f!=='string'||!f.split('.').every(p=>id.test(p)&&!['__proto__','constructor','prototype'].includes(p))) throw Error('Invalid projection field');
    }
    if(s.actor!==undefined) token(s.actor,'fallback actor');
  }
  return c;
}
export function loadConfig(file) {
  if(!fs.lstatSync(file).isFile()) throw Error('Config must be a regular file');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
  try {
    const st=fs.fstatSync(fd);
    if(!st.isFile() || st.size>65536) throw Error('Config must be a regular file <= 64 KiB');
    const b=Buffer.alloc(st.size); const n=fs.readSync(fd,b,0,b.length,0);
    return validateConfig(JSON.parse(b.subarray(0,n).toString('utf8')));
  } finally {fs.closeSync(fd);}
}
export function initConfig(file) {
  const c=defaultConfig();
  fs.writeFileSync(file,JSON.stringify(c,null,2)+'\n',{flag:'wx',mode:0o600});
  return c;
}
export function mcpTransport(c, localCommand, localArgs) {
  validateConfig(c);
  const t=c.transport;
  if(t.mode==='pipe') return {command:localCommand,args:localArgs};
  // A standard SSH client bridges stdin/stdout; no shell interpolation of user-supplied remote commands.
  return {command:'ssh',args:['-F','none','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ClearAllForwardings=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10','-p',String(t.port??22),'-l',t.user,t.host,'asdf-portable','mcp','serve']};
}
