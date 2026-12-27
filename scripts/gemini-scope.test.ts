import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { POST as admit } from "../src/app/api/gemini/batch/route";
import { GET as poll } from "../src/app/api/gemini/operations/route";
import { GET as listHooks, POST as createHook } from "../src/app/api/gemini/webhooks/route";
import { POST as webhook } from "../src/app/api/gemini/webhook/route";
import { admissionSchema } from "../src/lib/gemini-batch-admission";
import { Webhook } from "standardwebhooks";

const user = "123456789012345678";
const operator = "internal-test-only";
const batchKey = "batch-test-only";
const job = "bfb76906-5b2b-4bb4-817f-c58548d6acb4";
const tenant = "dbe559bf-27b9-4c54-82db-df603f510079";
const source = "344103c2-d3da-42a7-87c4-c6332680674b";
const input = { jobId: job, tenantKind: "server", tenantId: tenant, sourceId: source, sourceRevision: "a".repeat(64) };
const envSecret = "whsec_" + Buffer.from("test-webhook-signing-secret").toString("base64");
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
process.env.GEMINI_INTERNAL_API_TOKEN = operator;
process.env.GEMINI_BATCH_INTERNAL_API_TOKEN = batchKey;
process.env.GEMINI_API_KEY = "mock-only";
process.env.GEMINI_WEBHOOK_SECRET = envSecret;
delete process.env.GEMINI_BATCH_ADMISSION_ENABLED;
delete process.env.GEMINI_WEBHOOK_REGISTRATION_ENABLED;
function req(path: string, method: string, token?: string, body?: unknown, extra: Record<string, string> = {}) {
  return new NextRequest("https://muel-tree.vercel.app" + path, {
    method, headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
test("server-only batch admission, ownership, replay, no raw payloads, and verified webhook boundaries", async t => {
  const calls: Request[] = [];
  let admission: Record<string, unknown> | null = null;
  let providerCount = 0;
  let owner = user;
  let rowKind = "video";
  let hideAfterProvider = false;
  let hideRow = false;
  let state = "submitted";
  let receipt: Record<string, unknown> | null = null;
  const videoName = "models/veo-test/operations/job_1";
  const interactionName = "interactions/v1_test";
  let providerName = videoName;
  let providerStatus = "completed";
  let oversize = false;
  t.mock.method(globalThis, "fetch", async (inpt: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(inpt, init);
    const url = new URL(request.url);
    calls.push(request.clone());
    if (url.hostname === "discord.com") return Response.json({ id: user });
    if (url.hostname === "generativelanguage.googleapis.com") {
      providerCount++;
      assert.equal(url.pathname, "/v1beta/" + providerName);
      assert.equal(request.redirect, "error");
      if (hideAfterProvider) hideRow = true;
      if (oversize) return Response.json({ private: "x".repeat(257 * 1024) });
      return Response.json(providerName === interactionName
        ? { id: "v1_test", status: providerStatus, steps: ["SECRET_PROVIDER_BODY"] }
        : { done: true, response: { private: "SECRET_PROVIDER_BODY" } });
    }
    if (url.hostname !== "db.invalid") assert.fail("unexpected live fetch");
    if (url.pathname.endsWith("/gemini_batch_admissions")) {
      if (request.method === "POST") {
        const obj = await request.json();
        if (!admission) admission = { ...obj, state: "blocked_scope", expires_at: "2099-01-01T00:00:00Z" };
        return new Response(null, { status: 201 });
      }
      return Response.json(admission ? [admission] : []);
    }
    if (url.pathname.endsWith("/gemini_webhook_configs")) return Response.json([]);
    if (url.pathname.endsWith("/gemini_webhook_events")) {
      if (request.method === "POST") {
        const data = await request.json();
        if (!receipt) receipt = data;
        return new Response(null, { status: 201 });
      }
      return Response.json(receipt ? [receipt] : []);
    }
    if (url.pathname.endsWith("/gemini_operations")) {
      const who = url.searchParams.get("created_by_discord_user_id");
      const kind = url.searchParams.get("operation_type");
      const name = url.searchParams.get("operation_name");
      if (hideRow || (name && name !== "eq." + providerName) || (who && who !== "eq." + owner) || (kind && kind !== "eq." + rowKind)) return Response.json([]);
      if (request.method === "PATCH") {
        const data = await request.json();
        assert.equal("response" in data, false);
        state = data.status;
        return url.searchParams.has("select") ? Response.json([{status:state}]) : new Response(null, {status:204});
      }
      return Response.json([{ id: job, operation_name: providerName, operation_type: rowKind, status: state, model: "fixture" }]);
    }
    assert.fail("unexpected DB path");
  });
  const batch = "/api/gemini/batch";
  assert.equal((await admit(req(batch, "POST", "discord-token", { prompts: ["PRIVATE"] }))).status, 403);
  assert.equal((await admit(req(batch, "POST", operator, input))).status, 403);
  assert.equal((await admit(req(batch, "POST", batchKey, input, { origin: "https://muel-tree.vercel.app" }))).status, 403);
  assert.equal((await admit(req(batch, "POST", batchKey, input))).status, 503);
  process.env.GEMINI_BATCH_INTERNAL_API_TOKEN = operator;
  assert.equal((await admit(req(batch, "POST", operator, input))).status, 403);
  process.env.GEMINI_BATCH_INTERNAL_API_TOKEN = batchKey;
  assert.equal(calls.length, 0);
  process.env.GEMINI_BATCH_ADMISSION_ENABLED = "true";
  for (const body of [null, { ...input, prompts: ["PRIVATE"] }, { ...input, tenantId: user }, { ...input, model: "arbitrary" },
    { ...input, sourceRevision: "z".repeat(2048) }]) {
    assert.equal((await admit(req(batch, "POST", batchKey, body))).status, 400);
  }
  assert.equal(calls.length, 0);
  const first = await admit(req(batch, "POST", batchKey, input));
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { ok: true, jobId: job, state: "blocked_scope" });
  assert.equal((await admit(req(batch, "POST", batchKey, input))).status, 202);
  assert.equal((await admit(req(batch, "POST", batchKey, { ...input, tenantKind: "operator" }))).status, 409);
  assert.equal((await admit(req(batch, "POST", batchKey, { ...input, tenantId: source }))).status, 409);
  assert.equal((await admit(req(batch, "POST", batchKey, { ...input, sourceRevision: "b".repeat(64) }))).status, 409);
  assert.equal(admissionSchema.safeParse({...input, sourceId:user}).success,false);
  assert.equal(providerCount, 0);
  const named = "/api/gemini/operations?name=" + encodeURIComponent(providerName);
  assert.equal((await poll(req("/api/gemini/operations", "GET", "discord-token"))).status, 403);
  owner = "987654321012345678";
  assert.equal((await poll(req(named, "GET", "discord-token"))).status, 404);
  owner = user;
  rowKind = "batch";
  assert.equal((await poll(req(named, "GET", "discord-token"))).status, 403);
  rowKind = "video";
  hideRow = true;
  assert.equal((await poll(req(named, "GET", operator))).status, 404);
  hideRow = false;
  assert.equal(providerCount, 0);
  hideAfterProvider = true;
  assert.equal((await poll(req(named, "GET", "discord-token"))).status, 404);
  hideAfterProvider = false; hideRow = false;
  const ok = await poll(req(named, "GET", "discord-token"));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await ok.json(), { ok: true, operationName: providerName, status: "completed" });
  assert.equal(providerCount, 2);
  // Documented Interactions path and status enums, not a generic URL.
  providerName = interactionName; state = "submitted";
  const interaction = "/api/gemini/operations?name=" + encodeURIComponent(interactionName);
  assert.equal((await poll(req(interaction, "GET", "discord-token"))).status, 403);
  rowKind = "interaction"; owner = "987654321012345678";
  assert.equal((await poll(req(interaction, "GET", "discord-token"))).status, 404);
  assert.equal(providerCount, 2);
  owner = user;
  oversize = true;
  assert.equal((await poll(req(interaction, "GET", "discord-token"))).status, 502);
  oversize = false;
  providerStatus = "unexpected";
  assert.equal((await poll(req(interaction, "GET", "discord-token"))).status, 502);
  providerStatus = "requires_continuation";
  const action = await poll(req(interaction, "GET", "discord-token"));
  assert.deepEqual(await action.json(), { ok: true, operationName: interactionName, status: "notified" });
  providerStatus = "incomplete";
  const incomplete = await poll(req(interaction, "GET", "discord-token"));
  assert.deepEqual(await incomplete.json(), { ok: true, operationName: interactionName, status: "failed" });
  providerName = videoName; rowKind = "video";
  assert.equal(providerCount, 6);
  const before = calls.length;
  assert.equal((await createHook(req("/api/gemini/webhooks", "POST", "discord-token", {uri:"https://evil.invalid"}))).status, 403);
  assert.equal((await listHooks(req("/api/gemini/webhooks", "GET", "discord-token"))).status, 403);
  assert.equal((await createHook(req("/api/gemini/webhooks", "POST", operator, {uri:"https://evil.invalid"}))).status, 403);
  assert.equal((await createHook(req("/api/gemini/webhooks", "POST", operator, {subscribedEvents:["batch.succeeded"]}))).status, 400);
  assert.equal((await createHook(req("/api/gemini/webhooks", "POST", operator, {}))).status, 503);
  assert.equal(calls.length, before);
  function event(type:string, name:string, id:string, ageMs=0) {
    const payload = { type, id:"envelope-id-not-job", data:{id:name, text:"PRIVATE_WEBHOOK_BODY"} };
    const timestamp = new Date(Date.now() - ageMs);
    const signature = new Webhook(envSecret).sign(id,timestamp,JSON.stringify(payload));
    return req("/api/gemini/webhook","POST",undefined,payload,{"webhook-id":id,"webhook-timestamp":String(Math.floor(timestamp.getTime()/1000)),"webhook-signature":signature});
  }
  assert.equal((await webhook(req("/api/gemini/webhook","POST",undefined,{type:"video.generated"}))).status,401);
  assert.equal((await webhook(event("video.generated",providerName,"stale",6 * 60_000))).status,401);
  assert.equal((await webhook(event("batch.succeeded","batches/unknown","id-1"))).status,202);
  assert.equal(receipt,null);
  state = "submitted";
  assert.equal((await webhook(event("video.generated",providerName,"id-2"))).status,200);
  assert.equal((await webhook(event("video.generated",providerName,"id-2"))).status,200);
  assert.ok(receipt);
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_WEBHOOK_BODY/);
  // Actual documented thin interaction envelope: raw id maps to stored REST path.
  providerName = interactionName; rowKind = "interaction"; state = "submitted";
  assert.equal((await webhook(event("interaction.cancelled","v1_test","id-2"))).status,409);
  assert.equal(state,"submitted");
  receipt = null;
  assert.equal((await webhook(event("interaction.cancelled","v1_test","id-3"))).status,200);
  assert.equal(state,"cancelled");
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_WEBHOOK_BODY/);
  assert.equal(providerCount,6);
  assert.ok(calls.filter(c=>new URL(c.url).pathname.endsWith("/gemini_operations")&&c.method==="GET")
    .every(c=>!new URL(c.url).searchParams.get("select")?.includes("*")));
  const bodies = await Promise.all(calls.filter(c=>new URL(c.url).hostname==="db.invalid" && c.body).map(c=>c.text()));
  assert.doesNotMatch(bodies.join(" "),/SECRET_PROVIDER_BODY|PRIVATE_WEBHOOK_BODY|PRIVATE|prompts|discord_user_username/);
});
