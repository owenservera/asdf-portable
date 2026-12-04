// Pure policy selection: never resolves paths or authorizes an OS effect.
const own=(o,k)=>typeof k==='string'&&Object.hasOwn(o??{},k);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(x);
const alive=(x,now)=>x?.enabled===true&&Number.isFinite(Date.parse(x.expiresAt))&&Date.parse(x.expiresAt)>now;
const deny=reason=>({allowed:false,reason,effectAuthorized:false});
export function evaluate(policy,context,request,now=Date.now()){
 if(policy?.schema!=='asdf.v2/access/1'||!Number.isSafeInteger(policy.generation)||policy.generation<1||!Number.isFinite(now))return deny('invalid policy');
 if(request?.generation!==policy.generation)return deny('stale generation');
 // Context must be supplied by the independently authenticated connection adapter.
 if(context?.authenticated!==true||!id(context.connection)||!own(policy.connections,context.connection))return deny('unknown connection');
 const connection=policy.connections[context.connection];
 if(!alive(connection,now))return deny('connection disabled or expired');
 if(!id(request.sandbox)||!own(policy.sandboxes,request.sandbox)||!alive(policy.sandboxes[request.sandbox],now))return deny('sandbox disabled or unknown');
 const matches=Object.values(policy.bindings??{}).filter(b=>b?.connection===context.connection&&b.sandbox===request.sandbox&&alive(b,now));
 if(!matches.length)return deny('no active binding');
 if(!id(request.operation)||!own(policy.operations,request.operation))return deny('unknown capability');
 const resource=request.resource;
 if(!resource||!id(resource.id)||!own(policy.resources,resource.id))return deny('unknown resource');
 const declared=policy.resources[resource.id];
 if(declared.sandbox!==request.sandbox||!['machine','drive','folder','file'].includes(declared.kind)||declared.kind!==resource.kind)return deny('resource mismatch');
 // Resolved ancestry is supplied by the trusted resource catalogue, never the caller's path string.
 const lineage=[resource.id];let parent=declared.parent;
 while(parent!=null){if(!id(parent)||!own(policy.resources,parent)||lineage.includes(parent)||lineage.length>=256)return deny('invalid ancestry');const node=policy.resources[parent];if(node.sandbox!==request.sandbox||!['machine','drive','folder'].includes(node.kind))return deny('invalid ancestry');lineage.push(parent);parent=node.parent;}
 let allowed=false;
 for(const b of matches){
  if(!Array.isArray(b.grants))return deny('invalid grants');
  for(const g of b.grants){
   if(!g||!id(g.resource)||!own(policy.resources,g.resource)||!['allow','deny'].includes(g.effect)||!Array.isArray(g.operations)||!['self','descendants'].includes(g.scope))return deny('invalid grant');
   if(policy.resources[g.resource].sandbox!==request.sandbox)return deny('cross-sandbox grant');
   if(!g.operations.includes(request.operation))continue;
   if(g.resource!==resource.id&&!(g.scope==='descendants'&&lineage.includes(g.resource)))continue;
   if(g.effect==='deny')return deny('explicit deny');
   allowed=true;
  }
 }
 if(!allowed)return deny('not granted');
 if(declared.kind==='machine'||lineage.some(k=>policy.resources[k].kind==='machine'&&matches.some(b=>b.grants.some(g=>g.resource===k&&g.effect==='allow'&&g.operations.includes(request.operation))))){
  if(connection.fullMachine?.ownerApproved!==true||!alive(connection.fullMachine,now))return deny('full-machine activation required');
 }
 return {allowed:true,reason:'policy match only',effectAuthorized:false,generation:policy.generation,connection:context.connection,sandbox:request.sandbox,resource:resource.id,operation:request.operation};
}
