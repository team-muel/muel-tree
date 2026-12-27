import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import {
  createMemberLeftAdmin, createMemberLeftQueueSubmit, identifyMemberLeftActivity, memberLeftOrigin, type MemberLeftQueueRequest,
} from "../src/lib/muel-member-left-admin";
import {
  defaultMemberLeftSettings, memberLeftRead, memberLeftSave, memberLeftTemplate, renderMemberLeftTemplate,
} from "../src/lib/muel-member-left-contract";
import { GET, POST } from "../src/app/api/muel/admin/member-left/route";

const actor = "100000000000000001", guild = "100000000000000002", other = "100000000000000003";
const channel = "100000000000000004";
const id = "cebc7931-1bd6-4167-9ed5-a4c3002cc3bf";
const now = "2026-12-27T03:00:00.000Z";
const settings = defaultMemberLeftSettings(channel);
const output = {
  guild_id:guild, scope:"home", channels:[{id:channel,name:"synthetic-home"}],
  config:{...settings,guild_id:guild,updated_at:now},
  recent:[{kind:"test",status:"sent",created_at:now,sent_at:now}],
  test_allowed:true, runtime_enabled:false,
};
const get = (g=guild, headers:Record<string,string>={}) => new NextRequest(
  "https://muel-tree.vercel.app/api/muel/admin/member-left?guild="+g,{headers},
);
const post = (body:unknown, headers:Record<string,string>={}) => new NextRequest(
  "https://muel-tree.vercel.app/api/muel/admin/member-left",{
    method:"POST",headers:{"content-type":"application/json",origin:"https://muel-tree.vercel.app",...headers},
    body:JSON.stringify(body),
  },
);
const save = (payload: unknown = {...settings,expected_updated_at:now}) => ({
  operation:"save",guild_id:guild,request_id:id,payload,
});

test("default real route stays locked, even forged bearer and posts; no identity/network",async t=>{
  const saved = process.env.MUEL_MEMBER_LEFT_ADMIN_BRIDGE_ENABLED;
  delete process.env.MUEL_MEMBER_LEFT_ADMIN_BRIDGE_ENABLED;
  const net=t.mock.method(globalThis,"fetch",async()=>{throw Error("unexpected fetch");});
  try {
    for (const r of [
      await GET(get()),await GET(get(guild,{authorization:"Bearer forged"})),
      await POST(post(save(),{authorization:"Bearer forged"})),
    ]) {
      assert.equal(r.status,403);
      assert.equal(r.headers.get("cache-control"),"private, no-store");
      assert.equal((await r.json()).code,"management_locked");
    }
    assert.equal(net.mock.callCount(),0);
  } finally {
    if(saved===undefined) delete process.env.MUEL_MEMBER_LEFT_ADMIN_BRIDGE_ENABLED;
    else process.env.MUEL_MEMBER_LEFT_ADMIN_BRIDGE_ENABLED=saved;
  }
});

test("exact origin boundary does not accept arbitrary Discord subdomains, reflected origin or standalone mutation without origin",()=>{
  assert.equal(memberLeftOrigin(get()),true);
  assert.equal(memberLeftOrigin(get(guild,{origin:"https://muel-tree.vercel.app"})),true);
  assert.equal(memberLeftOrigin(get(guild,{origin:"https://evil.invalid"})),false);
  assert.equal(memberLeftOrigin(get(guild,{origin:"https://not-our-app.discordsays.com"})),false);
  assert.equal(memberLeftOrigin(new NextRequest("https://muel-tree.vercel.app/api/muel/admin/member-left",{method:"POST"})),false);
});

test("literal single-pass preview and validation, no recursive user/server substitution",()=>{
  assert.equal(renderMemberLeftTemplate("{user}: {server} {memberCount}",{user:"{server}",server:"home",memberCount:"7"}),"{server}: home 7");
  for(const value of ["{member}","{user","user}","{USER}","{{user}}","x".repeat(1001)]){
    assert.equal(memberLeftTemplate.safeParse(value).success,false,value);
  }
  assert.equal(memberLeftTemplate.safeParse(settings.message_template).success,true);
  assert.equal(memberLeftSave.safeParse({...settings,enabled:true,expected_updated_at:now}).success,false);
  assert.equal(memberLeftSave.safeParse({...settings,enabled:true,expected_updated_at:null,
    dyno_disabled_confirmed:true,alrohang_disabled_confirmed:true}).success,true);
  assert.equal(memberLeftSave.safeParse({...settings}).success,false,"CAS required even on disabled writes");
});

test("identity before submission; verified actor and allowlisted guild only; spoofed actor rejected",async()=>{
  let user:unknown=null, submitted:MemberLeftQueueRequest[]=[];
  const handlers=createMemberLeftAdmin({
    enabled:()=>true, allowedOrigin:memberLeftOrigin, allowedGuild:g=>g===guild,
    async identify(){return user;},
    async submit(req){submitted.push(req);return {state:"done",result: req.operation==="read"?output:{ok:true}};},
  });
  assert.equal((await handlers.GET(get("bad"))).status,400);
  assert.equal((await handlers.GET(get(other))).status,403);
  assert.equal((await handlers.GET(get())).status,401);
  user=actor;
  assert.equal((await handlers.POST(post({...save(),actor_id:other}))).status,400);
  assert.equal((await handlers.POST(post({...save(),guild_id:other}))).status,403);
  assert.equal((await handlers.POST(post({...save(),payload:{...settings,enabled:true,expected_updated_at:now}}))).status,400);
  assert.equal(submitted.length,0);
  const read=await handlers.GET(get(guild,{"x-actor-id":other,"x-admin":"true"}));
  assert.equal(read.status,200);
  assert.deepEqual(await read.json(),{ok:true,panel:output});
  assert.equal(submitted[0].actor_id,actor);
  assert.equal(submitted[0].operation,"read");
  assert.deepEqual(submitted[0].payload,{});
  const written=await handlers.POST(post(save()));
  assert.equal(written.status,200);
  assert.deepEqual(await written.json(),{ok:true});
  assert.equal(submitted[1].id,id);
  assert.equal(submitted[1].actor_id,actor);
  assert.equal(submitted[1].operation,"save");
  assert.deepEqual(submitted[1].payload,{...settings,expected_updated_at:now});
  assert.equal((await handlers.POST(post({operation:"test",guild_id:guild,request_id:id,
    payload:{channel_id:channel,test_confirmed:false}}))).status,400);
  assert.equal((await handlers.POST(post({operation:"test",guild_id:guild,request_id:id,
    payload:{channel_id:channel,test_confirmed:true}}))).status,200);
});

test("Bot is sole authority: denied/uncertain/duplicates and invalid or cross-guild data never become success",async()=>{
  let result:unknown=output, state:"done"|"denied"|"failed"|"duplicate"|"rate_limited"|"timeout"="done";
  const handlers=createMemberLeftAdmin({
    enabled:()=>true, allowedOrigin:()=>true, allowedGuild:()=>true,
    async identify(){return actor;},
    async submit(){return state==="done"?{state,result}:{state};},
  });
  for(const bad of [
    {...output,guild_id:other},
    {...output,config:{...output.config,guild_id:other}},
    {...output,rawMessage:"PRIVATE"},
    {...output,recent:[{...output.recent[0],user_id:actor}]},
    {...output,scope:"godak",test_allowed:true},
    {...output,scope:"godak",test_allowed:false}, // synthetic channel is not Godak destination
  ]){
    result=bad;assert.equal((await handlers.GET(get())).status,503);
  }
  assert.equal(memberLeftRead.safeParse({...output,runtime_enabled:undefined}).success,false);
  state="denied";assert.equal((await handlers.GET(get())).status,403);
  state="duplicate";assert.equal((await handlers.POST(post(save()))).status,409);
  state="rate_limited";const limited=await handlers.POST(post(save()));
  assert.equal(limited.status,429);assert.equal((await limited.json()).code,"rate_limited");
  state="timeout";const timeout=await handlers.POST(post(save()));
  assert.equal(timeout.status,504);
  assert.equal((await timeout.json()).code,"result_unconfirmed");
  state="failed";assert.equal((await handlers.POST(post(save()))).status,503);
  state="done";result={ok:true,messageId:"PRIVATE"};assert.equal((await handlers.POST(post(save()))).status,503);
});

test("synthetic service-only queue lifecycle: exact binding, one insert, pending to done, no replay",async()=>{
  let clock=Date.parse(now), inserts=0, reads=0;
  let row: Record<string,unknown>={};
  const request:MemberLeftQueueRequest={id,actor_id:actor,guild_id:guild,operation:"test",payload:{channel_id:channel,test_confirmed:true}};
  const submit=createMemberLeftQueueSubmit({
    now:()=>clock, async wait(ms){clock+=ms;},
    async insert(input){inserts++;if(inserts>1)return "duplicate";
      const {payload,...rest}=input;assert.deepEqual(payload,request.payload);row={...rest,result:null};return "inserted";},
    async read(r){assert.deepEqual(r,request);reads++;
      return {data:{...row,state:reads===1?"claimed":"done",result:reads===1?null:{ok:true}},failed:false};}
  });
  assert.deepEqual(await submit(request),{state:"done",result:{ok:true}});
  assert.equal(inserts,1);assert.equal(reads,2);
  assert.deepEqual(await submit(request),{state:"duplicate"});
  assert.equal(reads,2);
});

test("queue refuses mismatched actor/guild/id/operation/expiry and does not retry ambiguous write",async()=>{
  const request:MemberLeftQueueRequest={id,actor_id:actor,guild_id:guild,operation:"read",payload:{}};
  for(const patch of [
    {actor_id:other}, {guild_id:other}, {operation:"save"}, {id:"1cd3b470-e91b-4dc3-bd70-b2ff2eb214f0"},
    {expires_at:"2026-12-27T03:01:00Z"},
  ]){
    let clock=Date.parse(now), inserted=0, reads=0;
    let row:Record<string,unknown>={};
    const submit=createMemberLeftQueueSubmit({
      now:()=>clock,async wait(ms){clock+=ms;},
      async insert(input){inserted++;const {payload,...rest}=input;void payload;row=rest;return "inserted";},
      async read(){reads++;return {data:{...row,...patch,state:"done",result:output},failed:false};}
    });
    assert.deepEqual(await submit(request),{state:"unavailable"});
    assert.equal(inserted,1);assert.equal(reads,1);
  }
  let inserts=0, clock=Date.parse(now);
  const timeout=createMemberLeftQueueSubmit({
    now:()=>clock,async wait(ms){clock+=ms;},
    async insert(){inserts++;return "inserted";},
    async read(){return {data:null,failed:true};}
  });
  assert.deepEqual(await timeout(request),{state:"timeout"});assert.equal(inserts,1);
});

test("queue deadline drops even well-formed late completion",async()=>{
  let clock=Date.parse(now), row:Record<string,unknown>={}, reads=0;
  const request:MemberLeftQueueRequest={id,actor_id:actor,guild_id:guild,operation:"read",payload:{}};
  const submit=createMemberLeftQueueSubmit({
    now:()=>clock,async wait(ms){clock+=ms;},
    async insert(input){const {payload,...rest}=input;void payload;row=rest;return "inserted";},
    async read(){reads++;clock+=20_001;return {data:{...row,state:"done",result:output},failed:false};}
  });
  assert.deepEqual(await submit(request),{state:"timeout"});
  assert.equal(reads,1);
});

test("real first-party bearer verifier rejects other app, mismatched user, scope and expiry; no token disclosure",async t=>{
  const original=process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID;
  const app="100000000000000009";
  process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID=app;
  let proof:{application:{id:string},user:{id:string},scopes:string[],expires:string}={
    application:{id:app},user:{id:actor},scopes:["identify"],expires:new Date(Date.now()+60_000).toISOString(),
  };
  const mock=t.mock.method(globalThis,"fetch",async(input:string|URL|Request)=>{
    const url=String(input);
    if(url==="https://discord.com/api/users/@me")return Response.json({id:actor});
    if(url==="https://discord.com/api/v10/oauth2/@me")return Response.json(proof);
    throw Error("unexpected endpoint");
  });
  try {
    assert.equal(await identifyMemberLeftActivity(get()),null);
    assert.equal(mock.mock.callCount(),0);
    const bearer=get(guild,{authorization:"Bearer synthetic-only"});
    assert.equal(await identifyMemberLeftActivity(bearer),actor);
    const base=proof;
    for(const patch of [
      {application:{id:other}}, {user:{id:other}}, {scopes:["guilds"]},
      {expires:new Date(Date.now()-60_000).toISOString()},
    ]){
      proof={...base,...patch};assert.equal(await identifyMemberLeftActivity(bearer),null);
    }
  }finally{
    if(original===undefined)delete process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID;
    else process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID=original;
  }
});

test("queue admission rejection does not poll or retry",async()=>{
  let inserted=0,reads=0;
  const submit=createMemberLeftQueueSubmit({
    now:()=>Date.parse(now),async wait(){throw Error("unexpected wait");},
    async insert(){inserted++;return "rate_limited";},
    async read(){reads++;throw Error("unexpected read");}
  });
  assert.deepEqual(await submit({id,actor_id:actor,guild_id:guild,operation:"read",payload:{}}),{state:"rate_limited"});
  assert.equal(inserted,1);assert.equal(reads,0);
});
