// Room registry (WO-14). A room = one journal session (session id = room id) + one record here.
// Append-only registry.jsonl, folded on read, every write under registry.lock. Identity is self-declared until r006.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {journal,journalRoot} from '../journal.mjs';
import {defaultRoot,valid,now,RoomsError,readJsonl,appendJsonl,withLock} from './lib.mjs';

export const endpointDir=(root,room,member)=>path.join(root,'rooms',room,'endpoints',member);
const view=r=>({id:r.id,name:r.name,purpose:r.purpose,owner:r.owner,members:[...r.members],visibility:r.visibility,state:r.state,created_at:r.created_at,archived_at:r.archived_at,session:r.session});
const bad=(m,d)=>new RoomsError('invalid',m,d);
const need=(rooms,id)=>{const r=rooms.get(id);if(!r)throw new RoomsError('no_room','no such room: '+id);return r;};
const open=r=>{if(r.state!=='open')throw new RoomsError('archived','room is archived: '+r.id);};

export class Registry{
 constructor({root=defaultRoot,journalDir=journalRoot}={}){
  this.root=path.resolve(root);this.journalDir=journalDir;
  this.file=path.join(this.root,'registry.jsonl');this.lock=path.join(this.root,'registry.lock');
 }
 load(){
  const rooms=new Map();
  for(const r of readJsonl(this.file).rows){
   if(r.op==='create'){
    if(rooms.has(r.room.id))throw new RoomsError('corrupt','duplicate create '+r.room.id);
    rooms.set(r.room.id,{...r.room,members:[r.room.owner],state:'open',created_at:r.at,archived_at:null,session:r.room.id});
    continue;
   }
   const x=rooms.get(r.room);if(!x)throw new RoomsError('corrupt','op on unknown room '+r.room);
   if(r.op==='join')x.members.push(r.member);
   else if(r.op==='leave')x.members=x.members.filter(m=>m!==r.member);
   else if(r.op==='archive'){x.state='archived';x.archived_at=r.at;}
   else throw new RoomsError('corrupt','unknown registry op '+r.op);
  }
  return rooms;
 }
 mutate(fn){return withLock(this.lock,()=>{const out=fn(this.load());if(out.rows?.length)appendJsonl(this.file,out.rows);return out.result;});}
 audit(session,type,data){const j=journal({session,actor:'Rooms',source:'registry',dir:this.journalDir});try{j.emit(type,data);}finally{j.close();}}

 create({id,name,purpose='',owner,visibility='open'}={}){
  id??='room-'+randomUUID().slice(0,8);
  if(!valid(id))throw bad('id must match [A-Za-z0-9-]{1,100}');
  if(!valid(owner))throw bad('owner (--as) must match [A-Za-z0-9-]{1,100}');
  if(typeof name!=='string'||!name.trim()||name.length>100)throw bad('name must be 1..100 chars');
  if(typeof purpose!=='string'||purpose.length>500)throw bad('purpose must be at most 500 chars');
  if(!['open','invite'].includes(visibility))throw bad('visibility must be open or invite');
  return this.mutate(rooms=>{
   if(rooms.has(id))throw new RoomsError('exists','room exists: '+id);
   const at=now(),room={id,name:name.trim(),purpose,owner,visibility};
   this.audit(id,'registry.created',{room_id:id,name:room.name,owner,visibility,declared_by:owner,identity:'self-declared'});
   fs.mkdirSync(endpointDir(this.root,id,owner),{recursive:true});
   return {rows:[{op:'create',room,at}],result:view({...room,members:[owner],state:'open',created_at:at,archived_at:null,session:id})};
  });
 }
 join({room,member,by}={}){
  if(!valid(room)||!valid(member))throw bad('room and member (--as) are required identifiers');
  if(by!==undefined&&!valid(by))throw bad('by must be an identifier');
  return this.mutate(rooms=>{
   const r=need(rooms,room);open(r);
   if(r.members.includes(member))throw new RoomsError('already_member',member+' is already a member of '+room);
   if(by!==undefined&&!r.members.includes(by))throw new RoomsError('not_member',by+' is not a member of '+room+' and cannot add anyone');
   if(r.visibility==='invite'&&by===undefined)throw new RoomsError('forbidden','invite room: an existing member must add you (--by <member>)');
   fs.mkdirSync(endpointDir(this.root,room,member),{recursive:true});
   return {rows:[{op:'join',room,member,by:by??null,at:now()}],result:view({...r,members:[...r.members,member]})};
  });
 }
 leave({room,member}={}){
  if(!valid(room)||!valid(member))throw bad('room and member (--as) are required identifiers');
  return this.mutate(rooms=>{
   const r=need(rooms,room);open(r);
   if(!r.members.includes(member))throw new RoomsError('not_member',member+' is not a member of '+room);
   return {rows:[{op:'leave',room,member,at:now()}],result:view({...r,members:r.members.filter(m=>m!==member)})};
  });
 }
 archive({room,by}={}){
  if(!valid(room)||!valid(by))throw bad('room and by (--as) are required identifiers');
  return this.mutate(rooms=>{
   const r=need(rooms,room);open(r);
   if(r.owner!==by)throw new RoomsError('forbidden','only the owner ('+r.owner+') can archive '+room);
   const at=now();this.audit(room,'registry.archived',{room_id:room,declared_by:by,identity:'self-declared'});
   return {rows:[{op:'archive',room,by,at}],result:view({...r,state:'archived',archived_at:at})};
  });
 }
 // The check and fn() (the outbox append) run under the registry lock, so archive and send are strictly ordered.
 guardedSend({room,from},fn){
  if(!valid(room)||!valid(from))throw bad('room and from (--as) are required identifiers');
  return withLock(this.lock,()=>{
   const r=need(this.load(),room);open(r);
   if(!r.members.includes(from))throw new RoomsError('not_member',from+' is not a member of '+room+' (join first)');
   return fn(view(r));
  });
 }
 get(id){const r=this.load().get(id);return r?view(r):null;}
 list({as,all=false,state}={}){
  return [...this.load().values()].filter(r=>(all||r.visibility==='open'||(as&&r.members.includes(as)))&&(!state||r.state===state))
   .sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id)).map(view);
 }
}
