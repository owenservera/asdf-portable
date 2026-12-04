import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {journal,verify,readSession,watchProject} from './journal.mjs';
test('append, integrity, two streams, redaction, workspace changes',()=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'asdf-v2-journal-'));
 try{const dir=path.join(d,'journal');const a=journal({session:'test',actor:'ChatGPT',source:'transport',dir});const b=journal({session:'test',actor:'Claude',source:'transport',dir});a.emit('wire.send',{text:'hello',token:'fake'});b.emit('wire.receive',{text:'hello'});const stop=watchProject(a,d,10000);fs.writeFileSync(path.join(d,'code.txt'),'a');stop();a.close();b.close();
 const ev=readSession('test',dir);assert.equal(ev.filter(e=>e.type==='workspace.change').length,1);assert.equal(ev.find(e=>e.type==='wire.send').data.token,'[REDACTED]');assert.equal(ev.find(e=>e.type==='wire.receive').data.text,'hello');assert.ok(verify(a.file).length>3);
 const lines=fs.readFileSync(a.file,'utf8').trimEnd().split('\n');const e=JSON.parse(lines[1]);e.data.text='tampered';lines[1]=JSON.stringify(e);fs.writeFileSync(a.file,lines.join('\n')+'\n');assert.throws(()=>verify(a.file),/invalid chain/);
 }finally{fs.rmSync(d,{recursive:true,force:true});}
});
