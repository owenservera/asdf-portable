import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(new URL('../package.json',import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const npm = process.env.npm_execpath;
assert.ok(npm,'Run via npm run test:install');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'asdf-acceptance-'));
function run(command,args,cwd,input,expected=0) {
  const p=spawnSync(command,args,{cwd,input,encoding:'utf8',timeout:60000,windowsHide:true});
  assert.equal(p.status,expected,p.stderr||p.error?.message);
  return p.stdout.trim();
}
const npmRun=(args,cwd=root)=>run(process.execPath,[npm,...args],cwd);
try {
  const [pack]=JSON.parse(npmRun(['pack','--json','--pack-destination',temp]));
  assert.equal(pack.version,pkg.version);
  assert.ok(pack.files.some(f=>f.path==='cli.mjs'));
  assert.ok(pack.files.every(f=>!/\/(?:data|test-data|node_modules|target)\/|\.(db|sqlite|pem|key)$/.test('/'+f.path)));
  console.log('PASS package allowlist and version');
  const consumer=path.join(temp,'consumer');fs.mkdirSync(consumer);
  npmRun(['install','--prefix',consumer,'--ignore-scripts','--offline','--no-audit','--no-fund',path.join(temp,pack.filename)],consumer);
  const installed=path.join(consumer,'node_modules','asdf-portable','cli.mjs');
  const cli=(args,expected=0)=>run(process.execPath,[installed,...args],consumer,undefined,expected);
  assert.equal(npmRun(['exec','--offline','--','asdf-portable','--version'],consumer),pkg.version);
  console.log('PASS installed command entry point');
  assert.ok(JSON.parse(cli(['doctor'])).nodeSupported);
  assert.match(cli(['--help']),/connector check/);
  console.log('PASS help and doctor');
  const project=path.join(consumer,'sample');
  cli(['init',project]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(project,'asdf.project.json'),'utf8')).schema,'asdf.project/1');
  cli(['init',project],1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project,'asdf.project.json'),'utf8')).connectors,[]);
  console.log('PASS independent setup and no overwrite');
  assert.match(cli(['demo']),/PASS: two synthetic agents/);
  console.log('PASS offline workflow');
  const manifest=path.join(consumer,'manifest.json');
  fs.writeFileSync(manifest,cli(['connector','example']));
  assert.equal(JSON.parse(cli(['connector','check',manifest])).valid,true);
  fs.writeFileSync(manifest,'{}');cli(['connector','check',manifest],1);
  console.log('PASS connector author onboarding and invalid manifest rejection');
  const sample=path.join(consumer,'custom.mjs');
  fs.writeFileSync(sample,"import {defineConnector,createRegistry} from 'asdf-portable/connector'; const m={schema:'asdf.connector/1',id:'custom',version:'1.0.0',description:'Test',tools:[{name:'double',description:'Double',effect:'pure',inputSchema:{type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}}]}; const r=createRegistry([defineConnector(m,{double:({value})=>({value:value*2})})]); console.log(JSON.stringify(await r.call('custom__double',{value:21})));");
  assert.equal(JSON.parse(run(process.execPath,[sample],consumer)).value,42);
  console.log('PASS third-party connector import from installed SDK');
  const config=JSON.parse(cli(['mcp','config'])).mcpServers['asdf-portable'];
  const meta={'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'acceptance',version:'1.0.0'},'io.modelcontextprotocol/clientCapabilities':{}};
  const lines=[{jsonrpc:'2.0',id:1,method:'server/discover',params:{_meta:meta}},{jsonrpc:'2.0',id:2,method:'tools/call',params:{_meta:meta,name:'example__hash',arguments:{text:'acceptance'}}}].map(JSON.stringify).join('\n')+'\n';
  const replies=run(config.command,config.args,consumer,lines).split(/\r?\n/).map(JSON.parse);
  assert.ok(replies[0].result.supportedVersions.includes('2026-07-28'));
  assert.match(replies[1].result.content[0].text,/sha256/);
  console.log('PASS installed MCP config and stdio round trip');
  console.log('ALL 8 CLEAN-INSTALL ACCEPTANCE GATES PASSED');
} finally {fs.rmSync(temp,{recursive:true,force:true});}

