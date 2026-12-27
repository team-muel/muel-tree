import assert from "node:assert/strict";
import { test } from "node:test";
import { createBatchScopeGuard, checkProductionBatchScope, type ScopeAuthority, type ScopeSubject } from "../src/lib/gemini-batch-scope";

const ids = [
  "bfb76906-5b2b-4bb4-817f-c58548d6acb4",
  "dbe559bf-27b9-4c54-82db-df603f510079",
  "344103c2-d3da-42a7-87c4-c6332680674b",
  "fd77abd1-e55e-4c54-9f4b-30933785123c",
  "cd40e0ee-73dc-40d3-a72b-bcdbc4823bf5",
  "58661499-6473-4e9e-a734-550953d9c6ca",
  "58561499-6473-4e9e-a734-550953d9c6ca",
];
const now = 1_000_000;
const base: ScopeSubject = {
  admission: { jobId: ids[0], tenantKind: "operator", tenantId: ids[1], sourceId: ids[2], sourceRevision: "a".repeat(64) },
  ownerId: ids[3], workerId: ids[4], admittedAt: now - 1000, expiresAt: now + 86_399_000,
};
const grant: ScopeAuthority = {
  jobId: ids[0],
  tenantKind: "operator", tenantId: ids[1], ownerId: ids[3], workerId: ids[4], sourceId: ids[2], sourceRevision: "a".repeat(64),
  sourceClass: "public_nonpersonal_document", reuseBasis: "explicit_license_verified", personalData: false,
  purpose: "public_document_evaluation", transfer: "gemini_batch", grantId: ids[5], grantRevision: "b".repeat(64),
  validFrom: now - 2000, validUntil: now + 5000, revoked: false, privacyHoldAllowsPurpose: true,
};
const fail = { ok: false, code: "scope_unverified" };
test("production resolver does not invent ownership or rights and rejects all phases", async () => {
  for (const phase of ["prepare","submit","recover","fetch","apply"] as const) {
    assert.deepEqual(await checkProductionBatchScope(base,phase),fail);
  }
});
test("trusted metadata fixture distinguishes tenant, owner, worker, source and all private/unknown scope", async () => {
  for (const change of [
    {jobId:ids[6]}, {tenantKind:"user"},{tenantId:ids[6]}, {ownerId:ids[6]}, {workerId:ids[6]},
    {sourceId:ids[6]}, {sourceRevision:"d".repeat(64)}, {sourceClass:"dm"}, {sourceClass:"server_conversation"},
    {sourceClass:"user_memory"}, {personalData:true}, {reuseBasis:"unknown"}, {purpose:"bulk_archive"},
    {transfer:"standard"}, {revoked:true}, {privacyHoldAllowsPurpose:false}, {validUntil:now}, {validFrom:now+1},
    {grantRevision:null}, {rawPrompt:"not allowed"},
  ]) {
    const check = createBatchScopeGuard(async()=>({...grant,...change}),()=>now);
    assert.deepEqual(await check(base,"prepare"),fail);
  }
  const check = createBatchScopeGuard(async()=>grant,()=>now);
  assert.deepEqual(await check({...base, ownerId: ids[6]},"prepare"),fail);
  assert.deepEqual(await check({...base, expiresAt:now},"prepare"),fail);
  assert.deepEqual(await check({...base, expiresAt:now+86_400_000},"prepare"),fail);
  assert.deepEqual(await check({...base, admission:{...base.admission, tenantId:"123456789012345678"}},"prepare"),fail);
  assert.deepEqual(await createBatchScopeGuard(async()=>{throw Error("lookup unavailable");},()=>now)(base,"prepare"),fail);
});
test("reevaluate source and grant at each phase, recovery cannot resubmit, revocation and expiry stop apply", async () => {
  let current: unknown = grant, t=now, reads=0;
  const check = createBatchScopeGuard(async()=>{reads++;return current;},()=>t);
  const prepared = await check(base,"prepare");
  assert.ok(prepared.ok);
  const stamp = prepared.stamp;
  assert.equal((await check(base,"submit",stamp)).ok,true);
  assert.deepEqual(await check(base,"recover",stamp),{ok:true,stamp,intent:"reconcile_only"});
  assert.deepEqual(await check(base,"fetch",stamp),{ok:true,stamp,intent:"fetch_only"});
  assert.deepEqual(await check(base,"apply",stamp),{ok:true,stamp,intent:"apply_only"});
  assert.equal(reads,5);
  assert.deepEqual(await check(base,"recover"),fail);
  for (const mutation of [
    {jobId:ids[6]}, {revoked:true},{grantRevision:"e".repeat(64)}, {sourceRevision:"d".repeat(64)},
    {ownerId:ids[6]}, {tenantId:ids[6]}, {workerId:ids[6]}, {validUntil:now+6000},
  ]) {
    current={...grant,...mutation};
    for (const phase of ["submit","recover","fetch","apply"] as const) assert.deepEqual(await check(base,phase,stamp),fail);
  }
  current=grant;t=now+5000;
  assert.deepEqual(await check(base,"apply",stamp),fail);
  assert.deepEqual(await check(base,"recover",stamp),fail);
  current=null;t=now;
  assert.deepEqual(await check(base,"fetch",stamp),fail);
});

test("expiry crossing during asynchronous authority lookup fails closed", async () => {
  let t=now;
  const check = createBatchScopeGuard(async()=>{t=now+5000;return grant;},()=>t);
  assert.deepEqual(await check(base,"prepare"),fail);
});

test("scope result/telemetry contain neither raw prompt nor tenant/owner/worker/source identifiers", async t => {
  const log = t.mock.method(console, "log", ()=>undefined);
  const warn = t.mock.method(console, "warn", ()=>undefined);
  const error = t.mock.method(console, "error", ()=>undefined);
  const info = t.mock.method(console, "info", ()=>undefined);
  const check = createBatchScopeGuard(async()=>grant,()=>now);
  const result = await check(base,"prepare");
  assert.ok(result.ok);
  assert.deepEqual(Object.keys(result).sort(),["intent","ok","stamp"]);
  assert.deepEqual(Object.keys(result.stamp).sort(),["digest","expiresAt"]);
  for (const id of ids) assert.doesNotMatch(JSON.stringify(result),new RegExp(id));
  assert.deepEqual(await check({...base, rawPrompt:"PRIVATE", discordId:"123456789012345678"},"prepare"),fail);
  assert.deepEqual(await createBatchScopeGuard(async()=>({...grant,privacyHoldAllowsPurpose:false}),()=>now)(base,"prepare"),fail);
  assert.equal(log.mock.callCount()+warn.mock.callCount()+error.mock.callCount()+info.mock.callCount(),0);
});
