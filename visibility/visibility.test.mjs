import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {defaultConfig,initConfig,loadConfig,validateConfig,mcpTransport} from './config.mjs';
import {snapshot,renderReport} from './snapshot.mjs';
const now=Date.parse('2026-12-04T12:00:00Z');
const row=(actor,at,kind='working')=>JSON.stringify({agent:actor,at,kind,task:'task-1',status:'running',secret:'DO-NOT-EXPORT'});
function fixture(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'asdf-vis-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'asdf.config.json'),c=initConfig(file);
 const source={id:'events',root:'.',allowExternal:false,file:'events.jsonl',format:'jsonl',fields:{actor:'agent',kind:'kind',at:'at',task:'task',status:'status'}};
 c.visibility.sources.push(source);return {dir,file,c,source};
}
test('safe configuration is exclusive and empty by default',t=>{
 const {file}=fixture(t);assert.deepEqual(loadConfig(file),defaultConfig());assert.throws(()=>initConfig(file));
 assert.throws(()=>validateConfig({...defaultConfig(),apiKey:'secret'}));
 assert.throws(()=>validateConfig({...defaultConfig(),transport:{mode:'pipe',host:'other'}}));
});
test('transport preserves local stdio and generates strict Tailscale SSH wiring',()=>{
 const c=defaultConfig();assert.deepEqual(mcpTransport(c,'node',['cli','mcp','serve']),{command:'node',args:['cli','mcp','serve']});
 c.transport={mode:'tailscale',host:'runner.example.ts.net',user:'operator'};
 const ssh=mcpTransport(c,'node',[]);assert.equal(ssh.command,'ssh');assert.ok(ssh.args.includes('StrictHostKeyChecking=yes'));assert.ok(ssh.args.includes('ForwardAgent=no'));assert.deepEqual(ssh.args.slice(-3),['asdf-portable','mcp','serve']);
 for(const host of ['-oProxyCommand=x','evil.example.com','100.128.0.1','x.ts.net;evil','100.64.0.256'])assert.throws(()=>validateConfig({...c,transport:{...c.transport,host}}));
 assert.doesNotThrow(()=>validateConfig({...c,transport:{...c.transport,host:'100.64.0.1'}}));
});
test('metadata only, freshness, partial lines, malformed rows and actor folding',t=>{
 const {dir,file,c}=fixture(t);
 fs.writeFileSync(path.join(dir,'events.jsonl'),[row('a','2026-12-04T11:50:00Z'),row('a','2026-12-04T11:59:00Z'),row('b','2026-12-04T11:50:00Z'),'invalid',row('c','2026-12-04T11:59:10Z')].join('\n'));
 const s=snapshot(c,{configFile:file,now});assert.equal(s.sources[0].accepted,3);assert.equal(s.sources[0].rejected,1);
 assert.deepEqual(s.actors.map(a=>[a.actor,a.freshness]),[['a','recent'],['b','stale']]);assert.equal(s.livePresence,'not-verified');
 assert.doesNotMatch(JSON.stringify(s),/DO-NOT-EXPORT/);assert.doesNotMatch(renderReport(s),/DO-NOT-EXPORT/);
 assert.match(renderReport(s),/No network or execution performed/);
});
test('bounded reads, missing, traversal, and external scopes',t=>{
 const {dir,file,c,source}=fixture(t);
 c.visibility.maxBytesPerSource=512;
 fs.writeFileSync(path.join(dir,'events.jsonl'),'x'.repeat(10000)+'\n'+row('a','2026-12-04T11:59:00Z')+'\n');
 let s=snapshot(c,{configFile:file,now});assert.equal(s.totalBytes,512);assert.equal(s.sources[0].truncated,true);assert.equal(s.actors.length,1);
 source.file='absent.jsonl';assert.equal(snapshot(c,{configFile:file,now}).sources[0].state,'missing');
 source.file='../escape';assert.throws(()=>snapshot(c,{configFile:file,now}));
 source.file='events.jsonl';source.root=dir;assert.throws(()=>validateConfig(c));source.allowExternal=true;assert.equal(snapshot(c,{configFile:file,now}).actors.length,1);
});
test('directories and symbolic links are blocked; report values escaped',t=>{
 const {dir,file,c,source}=fixture(t);
 fs.mkdirSync(path.join(dir,'folder'));source.file='folder';assert.equal(snapshot(c,{configFile:file,now}).sources[0].state,'blocked');
 try{fs.symlinkSync(path.join(dir,'folder'),path.join(dir,'link'),'junction');source.file='link';assert.equal(snapshot(c,{configFile:file,now}).sources[0].state,'blocked');}catch(e){if(e.code!=='EPERM'&&e.code!=='EACCES')throw e;}
 const s=snapshot(c,{configFile:file,now});s.actors=[{actor:'<script>alert(1)</script>'}];assert.match(renderReport(s),/&lt;script&gt;/);assert.doesNotMatch(renderReport(s),/<script>/);
});
