// R001 pure policy decision; not an authentication, filesystem or execution layer.
const dialogue = new Set(['dialogue.join','dialogue.status','dialogue.send']);
const fileOps = new Set(['file.read','file.write','directory.list']);
const fullOps = new Set([...dialogue,...fileOps,'terminal.start','terminal.input','terminal.output','terminal.cancel']);
const own = (o,k) => Object.hasOwn(o ?? {},k);
export function admit(policy, principal, request, now=Date.now()) {
 const deny = reason => ({allowed:false,reason});
 if (policy?.schema !== 'claude-asdf/policy/1' || !Number.isSafeInteger(policy.generation) || policy.generation<1) return deny('invalid policy');
 if (typeof principal !== 'string' || !own(policy.principals,principal)) return deny('unknown principal');
 const p = policy.principals[principal];
 if (!p || p.mode==='off' || p.revoked) return deny('disabled');
 if (request?.generation !== policy.generation) return deny('stale generation');
 const expiry = Date.parse(p.expiresAt);
 if (!Number.isFinite(expiry) || !Number.isFinite(now) || now >= expiry) return deny('expired or unset');
 if (!['sandbox','folders','full'].includes(p.mode)) return deny('unknown profile');
 if (!fullOps.has(request.operation)) return deny('operation unavailable');
 if (p.mode === 'sandbox') {
  if (!own(p.sandboxes,request.scope)) return deny('unknown sandbox');
  if (!dialogue.has(request.operation)) return deny('backend not qualified');
  if (!p.sandboxes[request.scope].operations?.includes(request.operation)) return deny('operation not granted');
 } else if (p.mode === 'folders') {
  if (!own(p.folders,request.scope)) return deny('unknown root');
  if (!fileOps.has(request.operation)) return deny('operation not granted');
  if (request.operation==='file.write' && p.folders[request.scope].write!==true) return deny('read only');
  // Intentionally fail closed: native handle-based containment backend is not implemented.
  return deny('folder backend not qualified');
 } else {
  if (p.fullActivation?.ownerApproved!==true || Date.parse(p.fullActivation.expiresAt)<=now || !Number.isFinite(Date.parse(p.fullActivation?.expiresAt))) return deny('full activation absent or expired');
  // No machine execution is qualified in R001.
  return deny('full backend not qualified');
 }
 return {allowed:true,generation:policy.generation,scope:request.scope,operation:request.operation};
}
