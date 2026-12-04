// Pure ingress dependency filter. No execution or allocation authority.
import {createHash} from 'node:crypto';
const rules=[
 ['session.control',/\b(codex|zcode|opencode|antigravity|claude code|gemini cli|deepseek)\b.{0,80}\b(session|resume|steer|launch|worker|turn|harness|cli)\b|\b(session|resume|steer|launch|worker|turn)\b.{0,80}\b(codex|zcode|opencode|antigravity|claude code|gemini cli|deepseek)\b/i],
 ['host.terminal',/\b(powershell|asdf|termux|terminal sessions?|local host|native host|shell lanes?)\b/i],
 ['workspace.source',/\b(repo(?:sitory)?|git commit|git push|source files?|batch (?:read|write)|rust crate)\b/i],
 ['tool.discovery',/\b(tool registry|tool discovery|harness utility|provider variants?|capability discovery|native mcp|protocol harvest)\b/i],
 ['graph.publication',/\b(one graph|graph writer|durable river|graph ingestion|graph connectivity)\b/i],
 ['build.verify',/\b(recompile|rebuild|run (?:the )?tests|cargo test|build and deploy)\b/i],
 ['browser.control',/\b(browser control|chrome profile|cdp|native browser|browser session)\b/i],
 ['ui.integration',/\b(gpui|reprogrammable ui|ui elements|functional ui|codex store)\b/i]
];
const conceptual=/\b(conceptually|explain|what is|brainstorm|compare|design only|without (?:running|executing|editing)|no local execution)\b/i;
const explicitNo=/\b(no local execution|do not (?:run|execute|edit|launch)|without (?:running|executing|editing)|design only)\b/i;
const effect=/\b(implement|wire|install|rebuild|launch|run|resume|steer|register|deploy|create|fix|connect|harvest|verify|integrate)\b/i;
export function classifyRequirement(raw){
 if(typeof raw!=='string'||!raw.trim())throw Error('nonempty raw requirement required');
 const text=raw.replace(/\s+/g,' '),hits=rules.flatMap(([capability,re])=>{const m=re.exec(text);return m?[{capability,matched:m[0]}]:[]});
 const operational=hits.filter(h=>h.capability!=='ui.integration');
 let decision='unresolved',reason='insufficient explicit execution evidence';
 if(explicitNo.test(text)){decision='not-required';reason='explicit no-effect instruction'}
 else if(operational.length&&effect.test(text)&&!conceptual.test(text)){decision='required';reason='operational dependency and action'}
 else if(conceptual.test(text)&&!effect.test(text)){decision='not-required';reason='conceptual request'}
 return {decision,reason,capabilities:hits,implementationCandidate:hits.some(h=>h.capability==='ui.integration'),authority:'none',needsEvidence:decision==='unresolved'};
}
export function classifyIngress(batch){
 if(!batch||typeof batch.id!=='string'||!Array.isArray(batch.requirements)||!batch.requirements.length)throw Error('invalid ingress');
 const requirements=batch.requirements.map((raw,index)=>({index,requirementDigest:createHash('sha256').update(raw).digest('hex'),...classifyRequirement(raw)}));
 const decision=requirements.some(r=>r.decision==='required')?'required':requirements.some(r=>r.decision==='unresolved')?'unresolved':'not-required';
 return {schema:'vivim.harness-ingress-filter/1',batchId:batch.id,batchDigest:batch.digest??null,decision,requirements,authority:'none',route:decision==='not-required'?[]:['harness-protocol-harvest'],allocateWorkers:false};
}
