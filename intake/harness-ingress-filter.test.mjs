import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRequirement as classify,classifyIngress} from './harness-ingress-filter.mjs';
test('explicit operational dependency',()=>{
 for(const raw of ['Launch 30 terminal sessions and wire native Host','Steer the Codex session','Register provider variants and tool discovery','Verify the durable River graph writer'])assert.equal(classify(raw).decision,'required',raw);
});
test('non-effect and uncertain intent',()=>{
 for(const raw of ['Explain what is a coding harness','Design only a new local Host architecture'])assert.equal(classify(raw).decision,'not-required',raw);
 for(const raw of ['Create functional UI elements and store them in the Codex store','What should we do about performance?'])assert.equal(classify(raw).decision,'unresolved',raw);
});
test('immutable raw trace and no allocation authority',()=>{
 const input={id:'mixed',digest:'raw-digest',requirements:['Launch 30 terminal sessions','Explain what is a coding harness']};
 const before=JSON.stringify(input),a=classifyIngress(input),b=classifyIngress(input);
 assert.equal(JSON.stringify(input),before);assert.deepEqual(a,b);assert.equal(a.decision,'required');assert.equal(a.batchDigest,'raw-digest');assert.equal(a.requirements[1].index,1);assert.equal(a.requirements[0].requirementDigest.length,64);assert.equal(a.allocateWorkers,false);assert.equal(a.authority,'none');
 assert.equal(classifyIngress({id:'skip',requirements:['Explain what is a coding harness']}).route.length,0);
 assert.throws(()=>classify(''));assert.throws(()=>classifyIngress({id:'empty',requirements:[]}));
});
