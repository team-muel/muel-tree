import assert from "node:assert/strict";
import { test } from "node:test";
import { startWebOAuth, finishWebOAuth, canManageWebGuild, authorizeWebGuild, resolveChannelModule } from "../src/lib/muel-web-admin-contract";

const now = 1_000_000;
const config = { clientId: "111111111111111111", redirectUri: "https://muel-tree.vercel.app/api/muel/admin/auth/callback" };
const actorId = "222222222222222222", guildId = "333333333333333333";
const browser = "b".repeat(43), sessionId = "c".repeat(43);

test("web-only authorization requests exactly identify+guilds and fixed S256 callback", () => {
  const a = startWebOAuth(config, now), b = startWebOAuth(config, now);
  const url = new URL(a.authorizeUrl);
  assert.equal(url.origin, "https://discord.com");
  assert.deepEqual(url.searchParams.get("scope")?.split(" "), ["identify", "guilds"]);
  assert.equal(url.searchParams.get("redirect_uri"), config.redirectUri);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.notEqual(a.transaction.state, b.transaction.state);
  assert.notEqual(a.transaction.verifier, b.transaction.verifier);
  assert.throws(() => startWebOAuth({...config, redirectUri: "http://evil.test/api/muel/admin/auth/callback"}, now));
  assert.throws(() => startWebOAuth({...config, redirectUri: config.redirectUri + "?return=evil"}, now));
});

test("one-use callback, secretless exchange, no refresh storage or token in result", async () => {
  const { transaction } = startWebOAuth(config, now);
  let available = true, calls = 0;
  const deps = {
    async consume(b: string, state: string) {
      if (!available || b !== browser || state !== transaction.state) return null;
      available=false; return transaction;
    },
    async exchange(form: URLSearchParams) {
      calls++;
      assert.deepEqual(Object.fromEntries(form), {client_id: config.clientId, grant_type: "authorization_code",
        code: "test-code", code_verifier: transaction.verifier, redirect_uri: config.redirectUri});
      return {access_token: "test-only-token", token_type: "Bearer", scope:"identify guilds", expires_in:60, refresh_token:"never-store"};
    },
    async identify(token: string) { assert.equal(token,"test-only-token"); return {id:actorId}; },
    async createSession(s: unknown) {
      assert.deepEqual(s,{actorId,accessToken:"test-only-token",expiresAt:now+60_000});
      return sessionId;
    },
  };
  const input = {browserTransaction:browser,state:transaction.state,code:"test-code",issuer:"https://discord.com"};
  assert.equal(await finishWebOAuth(config,{...input,issuer:"https://evil.invalid"},deps,()=>now),null);
  assert.equal(await finishWebOAuth(config,{...input,browserTransaction:"d".repeat(43)},deps,()=>now),null);
  assert.deepEqual(await finishWebOAuth(config,input,deps,()=>now),{sessionId,expiresAt:now+60_000});
  assert.equal(await finishWebOAuth(config,input,deps,()=>now),null);
  assert.equal(calls,1);
});

test("extended, missing or expired scopes/transactions never create session", async () => {
  const { transaction } = startWebOAuth(config, now);
  let saves = 0;
  for (const scope of ["identify","identify guilds email", "identify identify"]) {
    assert.equal(await finishWebOAuth(config,{browserTransaction:browser,state:transaction.state,code:"test-code",issuer:"https://discord.com"},{
      async consume(){return transaction;},
      async exchange(){return {access_token:"test",token_type:"Bearer",scope,expires_in:60};},
      async identify(){return {id:actorId};},
      async createSession(){saves++;return sessionId;},
    },()=>now),null);
  }
  assert.equal(saves,0);
});

test("permission input must come from target guild and valid Discord bitset", () => {
  for(const v of [{id:guildId,owner:true,permissions:"0"},{id:guildId,owner:false,permissions:"8"},{id:guildId,owner:false,permissions:"32"}])
    assert.equal(canManageWebGuild(v,guildId),true);
  for(const v of [{id:guildId,owner:false,permissions:"0"},{id:guildId,owner:false,permissions:"16"},{id:actorId,owner:true,permissions:"32"},{id:guildId,owner:"true",permissions:"32"},{id:guildId,owner:true,permissions:"18446744073709551616"}])
    assert.equal(canManageWebGuild(v,guildId),false);
});

test("per-request reauthorization, bot install and expiry gate", async () => {
  let t=now, permissions="32", installed=true, calls=0;
  const session={actorId,accessToken:"test-only-token",expiresAt:now+10};
  const deps={async guilds(){calls++;return [{id:guildId,owner:false,permissions}];},
    async botInstalled(){return installed;}};
  assert.equal(await authorizeWebGuild(session,guildId,deps,()=>t),true);
  permissions="0"; assert.equal(await authorizeWebGuild(session,guildId,deps,()=>t),false);
  permissions="32"; installed=false; assert.equal(await authorizeWebGuild(session,guildId,deps,()=>t),false);
  installed=true; t=now+10; assert.equal(await authorizeWebGuild(session,guildId,deps,()=>t),false);
  assert.equal(calls,3);
});

test("channel override can narrow but never expand server allow policy", () => {
  for (const x of ["inherit","disabled","enabled"] as const) assert.equal(resolveChannelModule(false,x),false);
  assert.equal(resolveChannelModule(true,"enabled"),true);
  assert.equal(resolveChannelModule(true,"disabled"),false);
});

test("expired or crossed transaction fails before token exchange", async () => {
  const { transaction } = startWebOAuth(config, now);
  let calls=0;
  const input={browserTransaction:browser,state:transaction.state,code:"test-code",issuer:"https://discord.com"};
  for (const tx of [
    {...transaction, expiresAt:now}, {...transaction, expiresAt:now+300_001},
    {...transaction, clientId:actorId}, {...transaction, redirectUri:"https://other.invalid/api/muel/admin/auth/callback"},
    {...transaction,state:"d".repeat(43)}, {...transaction,verifier:transaction.verifier+"\n"},
  ]) {
    assert.equal(await finishWebOAuth(config,input,{
      async consume(){return tx;},
      async exchange(){calls++;throw Error("unexpected exchange");},
      async identify(){throw Error("unexpected identity");},
      async createSession(){throw Error("unexpected session");},
    },()=>now),null);
  }
  assert.equal(calls,0);
});

test("duplicate guild and provider failure cannot reach installation check", async () => {
  const session={actorId,accessToken:"test-only-token",expiresAt:now+30_000};
  let calls=0;
  const guild={id:guildId,owner:false,permissions:"32"};
  for (const guilds of [async()=>[guild,guild],async()=>{throw Error("provider failure");}]) {
    assert.equal(await authorizeWebGuild(session,guildId,{guilds, async botInstalled(){calls++;return true;}},()=>now),false);
  }
  assert.equal(calls,0);
});
