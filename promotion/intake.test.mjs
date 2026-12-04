import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {validateSubmission,inspectSubmission,stageSubmission} from './intake.mjs';
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(fn){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'asdf-promotion-'));
 try{
  const donor=path.join(root,'donor');fs.mkdirSync(donor);
  const source='export const x=1;\n';fs.writeFileSync(path.join(donor,'pure.mjs'),source);
  const m={schema:'asdf.promotion/1',id:'pure',source:{kind:'snapshot',revision:'R001'},files:[{path:'pure.mjs',sha256:hash(source)}],evidence:[{result:'passed',command:'node --test',reference:'fixture evidence'}]};
  return fn({root,donor,m,source});
 } finally{fs.rmSync(root,{recursive:true,force:true})}
}
test('snapshot inspected and staged without donor mutation, execution or overwrite',()=>fixture(({root,donor,m,source})=>{
 const dest=path.join(root,'stage');assert.equal(inspectSubmission(m,donor).files.length,1);
 const r=stageSubmission(m,donor,dest);assert.equal(r.executed,false);assert.equal(r.state,'staged-awaiting-independent-acceptance');
 assert.equal(fs.readFileSync(path.join(dest,'source/pure.mjs'),'utf8'),source);
 assert.equal(fs.readFileSync(path.join(donor,'pure.mjs'),'utf8'),source);
 assert.throws(()=>stageSubmission(m,donor,dest));assert.throws(()=>stageSubmission(m,donor,path.join(donor,'new')));
}));
test('refuse traversal, private files, missing evidence, duplicate files, tampered bytes',()=>fixture(({root,donor,m})=>{
 for(const p of ['../pure.mjs','private/secret.json','data/state.json','C:/pure.mjs','x.db','a/../x.js'])assert.throws(()=>validateSubmission({...m,files:[{path:p,sha256:'0'.repeat(64)}]}));
 assert.throws(()=>validateSubmission({...m,evidence:[]}));
 assert.throws(()=>validateSubmission({...m,files:[...m.files,...m.files]}));
 fs.writeFileSync(path.join(donor,'pure.mjs'),'changed');
 assert.throws(()=>stageSubmission(m,donor,path.join(root,'bad')),/Digest mismatch/);
 assert.equal(fs.existsSync(path.join(root,'bad')),false);
}));
test('Git source is the committed blob rather than mutable working tree',()=>fixture(({root,donor,m,source})=>{
 const git=(...args)=>{let r=spawnSync('git',['-C',donor,...args],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim()};
 git('init','-q');git('add','pure.mjs');git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','seed');
 const rev=git('rev-parse','HEAD');fs.writeFileSync(path.join(donor,'pure.mjs'),'changed');
 m.source={kind:'git',revision:rev};
 assert.equal(inspectSubmission(m,donor).files[0].data.toString(),source);
}));
