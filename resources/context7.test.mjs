import test from 'node:test';
import assert from 'node:assert/strict';
import {createContext7Client,repairRecipe,harnessesList} from './context7.mjs';
test('recipe is bounded, named and documentation-only',()=>{
 assert.equal(harnessesList().length,6);const r=repairRecipe('codex');
 assert.equal(r.maxRequests,3);assert.equal(r.authority,'documentation-only');assert.throws(()=>repairRecipe('shell'));
});
test('explicit resolve and three canonical retrieval requests; no credential in evidence',async()=>{
 let calls=[];
 const client=createContext7Client({key:'dummy-test-key',fetcher:async(url,options)=>{
  calls.push({url,options});
  return new Response(JSON.stringify({example:'docs'}),{status:200});
 }});
 const recipe=repairRecipe('opencode');
 await client.resolve(recipe);const r=await client.collect({...recipe,queries:['tampered']},'/example/docs');
 assert.equal(calls.length,4);assert.equal(calls[0].url.pathname,'/api/v2/libs/search');
 assert.equal(calls[1].url.pathname,'/api/v2/context');assert.equal(calls[1].url.searchParams.get('libraryId'),'/example/docs');
 assert.equal(calls[1].options.redirect,'error');assert.ok(calls.every(x=>x.url.hostname==='context7.com'));
 assert.equal(r.evidence.length,3);assert.equal(r.executed,false);assert.ok(!JSON.stringify(r).includes('dummy-test-key'));
 assert.ok(!JSON.stringify(r).includes('tampered'));
});
test('missing key, invalid ID and rate limit fail closed without retry',async()=>{
 assert.throws(()=>createContext7Client({key:''}),/API_KEY/);
 let calls=0;const client=createContext7Client({key:'dummy',fetcher:async()=>{calls++;return new Response('',{status:429})}});
 await assert.rejects(client.collect(repairRecipe('codex'),'https://evil.invalid'),/exact library ID/);assert.equal(calls,0);
 await assert.rejects(client.collect(repairRecipe('codex'),'/test/docs'),/429/);assert.equal(calls,1);
});
