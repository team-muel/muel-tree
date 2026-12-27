import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as server } from "../src/app/api/weave/server/route";
import { POST as feedback } from "../src/app/api/weave/feedback/route";
import { POST as telemetry } from "../src/app/api/service-events/route";
import { GET as exportNotes } from "../src/app/api/weave/export/route";
import { GET, POST, DELETE } from "../src/app/api/weave/memo/route";

const uid = "123456789012345678";
const id = "dbe559bf-27b9-4c54-82db-df603f510079";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
function request(method: string, data?: unknown, headers = { authorization: "Bearer test" }) {
  return new NextRequest("https://app.invalid/", { method, headers, body: JSON.stringify(data) });
}

test("paused endpoints return before authentication or database access", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error(); });
  for (const route of [server, feedback, telemetry]) assert.equal((await route()).status, 403);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await GET(new NextRequest("https://app.invalid/"))).status, 401);
  assert.equal((await GET(new NextRequest("https://app.invalid/", { headers: { origin: "https://other.invalid" } }))).status, 403);
  assert.equal(fetch.mock.callCount(), 0);
});

test("owner filtering, consent, duplicate requests and non-disclosing failures", async t => {
  const calls: Request[] = [];
  let failure = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).hostname === "discord.com") return Response.json({ id: uid });
    calls.push(req);
    if (failure) return Response.json({ message: "internal-detail" }, { status: 400 });
    if (req.method === "POST") return Response.json({ code: "23505" }, { status: 409 });
    return Response.json([{ id, content: "메모" }]);
  });
  for (const data of [null, { id, content: "메모" }, { id, content: "메모", saveToAccount: true, discord_user_id: "other" }]) {
    assert.equal((await POST(request("POST", data))).status, 400);
  }
  assert.equal(calls.length, 0);
  const report = await exportNotes(request("GET"));
  assert.equal(report.status, 200);
  assert.equal(report.headers.get("cache-control"), "private, no-store");
  assert.equal(calls.length, 2);
  for (const req of calls) {
    const url = new URL(req.url);
    const field = url.pathname.endsWith("/muel_user_memos") ? "discord_user_id" : "target_id";
    assert.equal(url.searchParams.get(field), "eq." + uid);
    assert.equal(url.searchParams.get("select"), "id,content,created_at");
  }
  const response = await POST(request("POST", { id, content: "메모", saveToAccount: true }));
  assert.equal(response.status, 200);
  assert.deepEqual(await calls[2].json(), { id, content: "메모", discord_user_id: uid });
  assert.equal(new URL(calls[3].url).searchParams.get("discord_user_id"), "eq." + uid);
  assert.equal((await DELETE(request("DELETE", { id }))).status, 200);
  const filters = new URL(calls[4].url).searchParams;
  assert.equal(filters.get("discord_user_id"), "eq." + uid);
  assert.equal(filters.get("id"), "eq." + id);
  failure = true;
  const error = await GET(request("GET"));
  assert.equal(error.status, 503);
  assert.doesNotMatch(await error.text(), /internal-detail/);
});

test("invalid OAuth input never reaches Discord or echoes the code", async t => {
  const { POST: exchange } = await import("../src/app/api/discord/token/route");
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error(); });
  for (const data of [null, { code: "sensitive-code", activitySlug: "unknown" }, { code: 42, activitySlug: "weave" }]) {
    const res = await exchange(new NextRequest("https://muel-tree.vercel.app/api/discord/token", {
      method: "POST",
      headers: { origin: "https://muel-tree.vercel.app" },
      body: JSON.stringify(data),
    }));
    assert.equal(res.status, 400);
    assert.doesNotMatch(await res.text(), /sensitive-code/);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
  }
  assert.equal(fetch.mock.callCount(), 0);
});
