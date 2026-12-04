import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate} from './access-policy-v2.mjs';
const now=Date.parse('2026-12-02T00:00:00Z'),active={enabled:true,expiresAt:'2026-12-03T00:00:00Z'};
const p=()=>({schema:'asdf.v2/access/1',generation:1,connections:{chatgpt:{...active},claude:{...active},extra:{...active}},sandboxes:{a:{...active},b:{...active}},operations:{'file.read':{},'file.write':{}},resources:{root:{sandbox:'a',kind:'folder',parent:null},f:{sandbox:'a',kind:'file',parent:'root'},g:{sandbox:'a',kind:'file',parent:'root'},bfile:{sandbox:'b',kind:'file',parent:null}},bindings:{x:{...active,connection:'chatgpt',sandbox:'a',grants:[{resource:'root',effect:'allow',scope:'descendants',operations:['file.read']},{resource:'f',effect:'allow',scope:'self',operations:['file.write']},{resource:'g',effect:'deny',scope:'self',operations:['file.read']}]},y:{...active,connection:'claude',sandbox:'a',grants:[{resource:'f',effect:'allow',scope:'self',operations:['file.read']}]},z:{...active,connection:'chatgpt',sandbox:'b',grants:[{resource:'bfile',effect:'allow',scope:'self',operations:['file.read']}]}}});
const c=(connection='chatgpt')=>({authenticated:true,connection});
const q=(resource='f',operation='file.read',sandbox='a')=>({generation:1,sandbox,resource:{id:resource,kind:resource==='root'?'folder':'file'},operation});
const cases=[
 ['folder inheritance',p=>evaluate(p,c(),q(),now),true],
 ['exact file write',p=>evaluate(p,c(),q('f','file.write'),now),true],
 ['sibling write denied',p=>evaluate(p,c(),q('g','file.write'),now),false],
 ['file exception overrides folder',p=>evaluate(p,c(),q('g'),now),false],
 ['second provider same sandbox',p=>evaluate(p,c('claude'),q(),now),true],
 ['third provider unbound',p=>evaluate(p,c('extra'),q(),now),false],
 ['one provider multiple sandboxes',p=>evaluate(p,c(),q('bfile','file.read','b'),now),true],
 ['wrong sandbox resource',p=>evaluate(p,c(),q('bfile'),now),false],
 ['wrong connection sandbox',p=>evaluate(p,c('claude'),q('bfile','file.read','b'),now),false],
 ['unauthenticated',p=>evaluate(p,{authenticated:false,connection:'chatgpt'},q(),now),false],
 ['stale generation',p=>evaluate(p,c(),{...q(),generation:0},now),false],
 ['revoked binding',p=>{p.bindings.x.enabled=false;return evaluate(p,c(),q(),now)},false],
 ['expired connection',p=>{p.connections.chatgpt.expiresAt='2026-12-01';return evaluate(p,c(),q(),now)},false],
 ['unknown operation',p=>evaluate(p,c(),q('f','terminal.start'),now),false],
 ['prototype resource',p=>evaluate(p,c(),q('constructor'),now),false],
 ['cycle rejected',p=>{p.resources.root.parent='root';return evaluate(p,c(),q(),now)},false],
 ['cross sandbox ancestry',p=>{p.resources.root.sandbox='b';return evaluate(p,c(),q(),now)},false],
 ['unknown resource',p=>evaluate(p,c(),q('../x'),now),false],
 ['deny across bindings',p=>{p.bindings.n={...p.bindings.x,grants:[{resource:'f',effect:'deny',scope:'self',operations:['file.read']}]};return evaluate(p,c(),q(),now)},false],
 ['machine grant needs approval',p=>{p.resources.root.kind='machine';return evaluate(p,c(),q(),now)},false]
];for(const [name,fn,expected] of cases)test(name,()=>{const r=fn(p());assert.equal(r.allowed,expected);assert.equal(r.effectAuthorized,false)});
