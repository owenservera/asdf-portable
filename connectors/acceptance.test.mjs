import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRegistry, defineConnector, validateManifest } from './sdk.mjs';
import { manifest, exampleConnector } from './example.mjs';
import { MODERN, LEGACY } from './mcp.mjs';
const registry = createRegistry([exampleConnector]);
const input = {text:'hello'};
test('connector manifest + registered pure tool', async () => {
  assert.equal(validateManifest(manifest).id,'example');
  assert.equal(registry.list()[0].name,'example__hash');
  assert.equal((await registry.call('example__hash',input)).sha256,'2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
});
test('deny invalid manifests, effects, missing handlers, and duplicates', () => {
  assert.throws(()=>validateManifest({...manifest,schema:'asdf.connector/2'}));
  assert.throws(()=>validateManifest({...manifest,tools:[{...manifest.tools[0],effect:'shell'}]}));
  assert.throws(()=>defineConnector(manifest,{}));
  assert.throws(()=>createRegistry([exampleConnector,exampleConnector]));
});
test('deny wrong name, extra fields, long arguments and wrong type', async () => {
  for (const [name,args] of [['unknown',{}],['example__hash',{}],['example__hash',{text:5}],['example__hash',{text:'x'.repeat(4097)}],['example__hash',{text:'x',path:'secret'}]]) await assert.rejects(registry.call(name,args));
});
const req = (id,method,params={}) => ({jsonrpc:'2.0',id,method,params});
const meta = {'io.modelcontextprotocol/protocolVersion':MODERN,'io.modelcontextprotocol/clientInfo':{name:'test',version:'1.0.0'},'io.modelcontextprotocol/clientCapabilities':{}};
function stdio(messages) {
  const cli=fileURLToPath(new URL('../cli.mjs',import.meta.url));
  const p=spawnSync(process.execPath,[cli,'mcp','serve'],{encoding:'utf8',input:messages.map(x=>JSON.stringify(x)).join('\n')+'\n',timeout:10000});
  assert.equal(p.status,0,p.stderr);
  assert.equal(p.stderr,'');
  return p.stdout.trim().split(/\r?\n/).map(JSON.parse);
}
test('modern independent stdio requests and unsupported version',()=> {
  const [discover,list,call,denied,unsupported]=stdio([
    req(1,'server/discover',{_meta:meta}),req(2,'tools/list',{_meta:meta}),
    req(3,'tools/call',{_meta:meta,name:'example__hash',arguments:input}),
    req(4,'tools/call',{_meta:meta,name:'unknown',arguments:{}}),
    req(5,'tools/list',{_meta:{...meta,'io.modelcontextprotocol/protocolVersion':'1900-01-01'}})
  ]);
  assert.deepEqual(discover.result.supportedVersions,[MODERN,LEGACY]);
  assert.equal(list.result.resultType,'complete');
  assert.equal(list.result.tools[0].name,'example__hash');
  assert.match(call.result.content[0].text,/sha256/);
  assert.equal(denied.result.isError,true);
  assert.equal(unsupported.error.code,-32022);
});
test('legacy handshake and tool call over stdio',()=> {
  const [early,init,list,call]=stdio([req(0,'tools/list'),
    req(1,'initialize',{protocolVersion:LEGACY,capabilities:{},clientInfo:{name:'test',version:'1.0.0'}}),
    {jsonrpc:'2.0',method:'notifications/initialized'},req(2,'tools/list'),req(3,'tools/call',{name:'example__hash',arguments:input})]);
  assert.ok(early.error);
  assert.equal(init.result.protocolVersion,LEGACY);
  assert.equal(list.result.tools.length,1);
  assert.match(call.result.content[0].text,/sha256/);
});

