import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const digest = data => createHash('sha256').update(data).digest('hex');
const sha = /^[0-9a-f]{64}$/;
const allowed = /\.(mjs|js|ts|rs|toml|json|md|ps1|txt)$/i;
const excluded = /(^|\/)(?:\.git|\.env[^/]*|\.runtime|data|test-data|target|node_modules|logs?|profiles?|credentials?|private[^/]*)(\/|$)/i;
const credential = /gh[pousr]_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{30,}|ctx7sk[A-Za-z0-9_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/;
const safePath = p => typeof p==='string' && p.length<=256 && /^[A-Za-z0-9_.\/-]+$/.test(p) && !p.startsWith('/') && p.split('/').every(s=>s && s!=='.' && s!=='..') && allowed.test(p) && !excluded.test(p);
const fail = x => {throw Error(x)};
export function validateSubmission(m) {
  if(!m || m.schema!=='asdf.promotion/1' || typeof m.id!=='string' || !/^[a-z][a-z0-9-]{0,63}$/.test(m.id) ||
      !['git','snapshot'].includes(m.source?.kind) || typeof m.source?.revision!=='string' ||
      (m.source.kind==='git' ? !/^[a-f0-9]{40}$/.test(m.source.revision) : !/^[A-Za-z0-9._-]{1,100}$/.test(m.source.revision)) ||
      !Array.isArray(m.files) || !m.files.length || m.files.length>50 ||
      !Array.isArray(m.evidence) || !m.evidence.length || m.evidence.some(e=>!e || e.result!=='passed' || typeof e.command!=='string' || !e.command.trim() || typeof e.reference!=='string' || !e.reference.trim()))
    fail('Invalid promotion candidate or missing passing lab evidence');
  const names = new Set();
  for(const f of m.files) {
    if(!safePath(f.path) || !sha.test(f.sha256??'') || names.has(f.path.toLowerCase())) fail('Unsafe or duplicate source path');
    names.add(f.path.toLowerCase());
  }
  return structuredClone(m);
}
function git(root,args) {
  const r=spawnSync('git',['-C',root,...args],{maxBuffer:2*1024*1024,timeout:10000,windowsHide:true});
  if(r.status!==0) fail('Pinned Git object unavailable');
  return r.stdout;
}
function within(root,child) {
  const rel=path.relative(root,child);
  return rel==='' || (!rel.startsWith('..'+path.sep) && rel!=='..' && !path.isAbsolute(rel));
}
export function inspectSubmission(raw, donor) {
  const m=validateSubmission(raw), root=fs.realpathSync(donor);
  const files=[];
  for(const f of m.files) {
    let data;
    if(m.source.kind==='git'){
      const tree=git(root,['ls-tree',m.source.revision,'--',f.path]).toString();
      if(!/^100(644|755) blob [a-f0-9]+\t/.test(tree)) fail('Not a regular pinned source file: '+f.path);
      data=git(root,['show',m.source.revision+':'+f.path]);
    } else {
      const candidate=path.join(root,...f.path.split('/'));
      const actual=fs.realpathSync(candidate);
      if(!within(root,actual) || !fs.lstatSync(candidate).isFile() || fs.statSync(actual).size>2*1024*1024) fail('Unsafe snapshot source: '+f.path);
      data=fs.readFileSync(actual);
    }
    if(data.length>2*1024*1024 || data.includes(0) || credential.test(data.toString('utf8'))) fail('Source rejected: '+f.path);
    if(digest(data)!==f.sha256) fail('Digest mismatch: '+f.path);
    files.push({path:f.path,sha256:f.sha256,bytes:data.length,data});
  }
  return {manifest:m,root,files};
}
export function stageSubmission(manifest,donor,destination) {
  const inspected=inspectSubmission(manifest,donor);
  const output=path.resolve(destination);
  const parent=fs.realpathSync(path.dirname(output));
  const canonical=path.join(parent,path.basename(output));
  if(within(inspected.root,canonical)) fail('Staging must not write into donor');
  fs.mkdirSync(canonical);
  try {
    for(const f of inspected.files){
      const target=path.join(canonical,'source',...f.path.split('/'));
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.writeFileSync(target,f.data,{flag:'wx'});
    }
    const receipt={schema:'asdf.promotion-receipt/1',id:inspected.manifest.id,source:inspected.manifest.source,files:inspected.files.map(({data,...f})=>f),evidence:inspected.manifest.evidence,state:'staged-awaiting-independent-acceptance',executed:false};
    fs.writeFileSync(path.join(canonical,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
    return receipt;
  } catch(error){ throw Error('Staging incomplete; inspect new candidate directory. '+error.message); }
}
