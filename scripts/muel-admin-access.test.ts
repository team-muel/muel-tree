import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { createMuelAdminOverview } from "../src/lib/muel-admin-access";
import { GET } from "../src/app/api/muel/admin/overview/route";

const user = "123456789012345678", guild = "234567890123456789", foreign = "345678901234567890";
const now = 2_000_000;
const req = (id=guild, headers:Record<string,string>={}) => new NextRequest("https://muel-tree.vercel.app/api/muel/admin/overview?guild="+id, {headers});
const grant = {
  actorId:user, guildId:guild, member:true, muelInstalled:true, permissions:"32",
  verifiedAt:now-1000, expiresAt:now+1000,
};
const data={
  guildId:guild, youtube:{activeSubscriptions:2,delivered24h:5,failed24h:1,uncertain24h:0},
  announcements:{enabled:1,paused:1}, questionOfDay:{configured:true,enabled:false},
  welcome:{configured:false,enabled:false},
};
test("real gated endpoint never reads any token, guild or private source", async t => {
  const fetch=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected fetch");});
  for(const request of [req(),req(guild,{authorization:"Bearer identify-only","x-admin":"true"}),
    req(foreign,{authorization:"Bearer operator","x-guild-id":guild}),req(guild,{origin:"https://evil.invalid"})]) {
    const response=await GET(request);
    assert.equal(response.status,403);
    assert.equal(response.headers.get("cache-control"),"private, no-store");
    assert.deepEqual(await response.json(),{error:"management authorization not connected",code:"management_locked"});
  }
  assert.equal(fetch.mock.callCount(),0);
});
test("synthetic future adapter rejects missing/cross-server/ordinary member/forged or stale permissions before data",async()=>{
  let reads=0, identities=0, grants=0, identity:unknown=user, current:unknown=grant;
  const handle=createMuelAdminOverview({
    async identify(){identities++;return identity;},
    async authorize(actor,target){grants++;assert.equal(actor,user);assert.equal(target,guild);return current;},
    async readOverview(){reads++;return data;},
  },()=>now);
  assert.equal((await handle(req(guild,{origin:"https://evil.invalid"}))).status,403);
  assert.equal((await handle(req("bad"))).status,400);
  assert.equal(identities,0);
  identity=null;assert.equal((await handle(req())).status,401);
  assert.equal(grants,0);identity=user;
  for(const replacement of [
    {permissions:"0"},{permissions:"1"},{permissions:"16"},{permissions:"-1"},{permissions:"18446744073709551616"},
    {member:false},{muelInstalled:false},{actorId:foreign},{guildId:foreign},
    {verifiedAt:now+1},{verifiedAt:now-31_000},{expiresAt:now},{expiresAt:now+60_000},
    {role:"admin"}, {clientAdmin:true},
  ]) {
    current={...grant,...replacement};
    assert.equal((await handle(req(guild,{"x-admin":"true"}))).status,403);
  }
  assert.equal(reads,0);
  current=null;assert.equal((await handle(req())).status,403);assert.equal(reads,0);
});
test("actual-shaped ManageGuild and Administrator synthetic grants are paired to actor and guild; response aggregate only",async()=>{
  let reads=0, checks=0, perm="32";
  const handle=createMuelAdminOverview({
    async identify(){return user;},
    async authorize(actor,target){checks++;assert.equal(actor,user);assert.equal(target,guild);return {...grant,permissions:perm};},
    async readOverview(target){reads++;assert.equal(target,guild);return data;},
  },()=>now);
  for(const permission of ["32","8"]){
    perm=permission;
    const res=await handle(req());
    assert.equal(res.status,200);
    assert.equal(res.headers.get("cache-control"),"private, no-store");
    const body=await res.text();
    assert.doesNotMatch(body,new RegExp(user+"|"+guild+"|permissions"));
    assert.deepEqual(JSON.parse(body),{ok:true,overview:{youtube:data.youtube,announcements:data.announcements,questionOfDay:data.questionOfDay,welcome:data.welcome}});
  }
  assert.equal(checks,4);assert.equal(reads,2);
});
test("synthetic read is discarded on revocation or wrong-guild/raw payload; no error detail exposure",async()=>{
  let current:unknown=grant, output:unknown=data, reads=0, throwRead=false;
  const handle=createMuelAdminOverview({
    async identify(){return user;},
    async authorize(){return current;},
    async readOverview(){reads++;if(throwRead)throw Error("private-db-detail");return output;},
  },()=>now);
  output={...data,guildId:foreign};assert.equal((await handle(req())).status,503);
  output={...data,rawMessage:"PRIVATE",userId:user};assert.equal((await handle(req())).status,503);
  output={...data,youtube:{...data.youtube,channelId:foreign}};assert.equal((await handle(req())).status,503);
  output=data;throwRead=true;
  const error=await handle(req());assert.equal(error.status,503);assert.doesNotMatch(await error.text(),/private-db-detail/);
  throwRead=false;
  const revoked=createMuelAdminOverview({
    async identify(){return user;},
    async authorize(){return current;},
    async readOverview(){current={...grant,permissions:"0"};return data;},
  },()=>now);
  assert.equal((await revoked(req())).status,403);
  assert.equal(reads,4);
});
