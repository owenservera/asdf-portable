import test from 'node:test';
import assert from 'node:assert/strict';
import {admit} from './policy.mjs';
const now=Date.parse('2026-12-02T20:00:00Z');
const policy=()=>({schema:'claude-asdf/policy/1',generation:1,principals:{claude:{mode:'sandbox',expiresAt:'2026-12-03T00:00:00Z',sandboxes:{a:{operations:['dialogue.send']},b:{operations:['dialogue.status']}}}}});
const req=(scope='a',operation='dialogue.send',generation=1)=>({scope,operation,generation});
const cases=[
 ['first sandbox',p=>admit(p,'claude',req(),now),true],
 ['second sandbox',p=>admit(p,'claude',req('b','dialogue.status'),now),true],
 ['cross sandbox operation',p=>admit(p,'claude',req('b'),now),false],
 ['unknown sandbox',p=>admit(p,'claude',req('c'),now),false],
 ['path traversal as scope',p=>admit(p,'claude',req('../a'),now),false],
 ['unknown principal',p=>admit(p,'other',req(),now),false],
 ['prototype principal',p=>admit(p,'constructor',req(),now),false],
 ['terminal refused',p=>admit(p,'claude',req('a','terminal.start'),now),false],
 ['grant mutation refused',p=>admit(p,'claude',req('a','grant.add'),now),false],
 ['stale generation',p=>admit(p,'claude',req('a','dialogue.send',0),now),false],
 ['expired',p=>admit(p,'claude',req(),now+86400000),false],
 ['revoked',p=>{p.principals.claude.revoked=true;return admit(p,'claude',req(),now)},false],
 ['off',p=>{p.principals.claude.mode='off';return admit(p,'claude',req(),now)},false],
 ['unset expiry',p=>{p.principals.claude.expiresAt=null;return admit(p,'claude',req(),now)},false],
 ['folder unqualified',p=>{Object.assign(p.principals.claude,{mode:'folders',folders:{a:{write:true}}});return admit(p,'claude',req('a','file.read'),now)},false],
 ['full unapproved',p=>{p.principals.claude.mode='full';return admit(p,'claude',req(),now)},false],
 ['full backend unqualified',p=>{Object.assign(p.principals.claude,{mode:'full',fullActivation:{ownerApproved:true,expiresAt:'2026-12-03T00:00:00Z'}});return admit(p,'claude',req(),now)},false]
];
for(const [name,fn,expected] of cases)test(name,()=>assert.equal(fn(policy()).allowed,expected));
