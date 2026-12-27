import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { createDiscordPkce, discordPkceChallenge } from "../src/lib/discord-pkce";

process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID = "111111111111111111";
delete process.env.NEXT_PUBLIC_GOMDORI_DISCORD_CLIENT_ID;

const exchangeRoute = import("../src/app/api/discord/token/route");
async function POST(req: NextRequest) {
  return (await exchangeRoute).POST(req);
}
const code = "synthetic-auth-code";
const verifier = "a".repeat(64);

function request(data: unknown, origin: string | null = "https://111111111111111111.discordsays.com") {
  return new NextRequest("https://muel-tree.vercel.app/api/discord/token", {
    method: "POST",
    headers: { ...(origin ? { origin } : {}), "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

test("S256 matches RFC 7636 and Web Crypto produces fresh 256-bit verifier values", async () => {
  assert.equal(
    await discordPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
  const first = await createDiscordPkce();
  const second = await createDiscordPkce();
  assert.match(first.verifier, /^[a-f0-9]{64}$/);
  assert.match(first.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.challenge, createHash("sha256").update(first.verifier, "ascii").digest("base64url"));
  assert.notEqual(first.verifier, second.verifier);
  assert.notEqual(first.challenge, second.challenge);
});

test("rejects legacy, malformed, injected, unknown-activity and cross-origin exchanges before calling Discord", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fetch"); });
  const valid = { code, activitySlug: "weave", code_verifier: verifier };
  for (const data of [
    null,
    { code, activitySlug: "weave" },
    { ...valid, code_verifier: "a".repeat(42) },
    { ...valid, code_verifier: "a".repeat(129) },
    { ...valid, code_verifier: "a".repeat(43) + " " },
    { ...valid, code_verifier: "a".repeat(43) + "\n" },
    { ...valid, code_verifier: "=".repeat(43) },
    { ...valid, code_verifier: "가".repeat(43) },
    { ...valid, activitySlug: "unknown" },
    { ...valid, client_id: "attacker-client" },
    { ...valid, client_secret: "not-accepted" },
    { ...valid, grant_type: "refresh_token" },
  ]) {
    const res = await POST(request(data));
    assert.equal(res.status, 400);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.doesNotMatch(await res.text(), /synthetic-auth-code|not-accepted/);
  }
  assert.equal((await POST(request({ ...valid, activitySlug: "gomdori-mafia" }))).status, 503);
  for (const origin of [null, "null", "https://untrusted.invalid", "https://222222222222222222.discordsays.com", "https://111111111111111111.discordsays.com.untrusted.invalid"]) {
    const response = await POST(request(valid, origin));
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("successful exchange uses none authentication, registered client and verifier, exposing only access token", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    assert.equal(req.url, "https://discord.com/api/oauth2/token");
    assert.equal(req.method, "POST");
    assert.equal(req.headers.get("authorization"), null);
    assert.match(req.headers.get("Content-Type") ?? "", /^application\/x-www-form-urlencoded/);
    assert.equal(req.redirect, "error");
    assert.equal(req.cache, "no-store");
    const form = new URLSearchParams(await req.text());
    assert.deepEqual(Object.fromEntries(form), {
      client_id: "111111111111111111",
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
    });
    return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", scope: "identify", expires_in: 60 });
  });
  for (const origin of ["https://111111111111111111.discordsays.com", "https://muel-tree.vercel.app", "http://localhost:3000"]) {
    const res = await POST(request({ code, activitySlug: "weave", code_verifier: verifier }, origin));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await res.json(), { access_token: "synthetic-access" });
  }
  assert.equal(mock.mock.callCount(), 3);
});

test("rejected verifier/code, provider failures, and invalid token responses are fail-closed with no secret retry", async (t) => {
  let scenario = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    switch (scenario) {
      case 0: return Response.json({ error: "invalid_grant", detail: code + verifier }, { status: 400 });
      case 1: return Response.json({ detail: "provider-private-detail" }, { status: 429 });
      case 2: return Response.json({ detail: "provider-private-detail" }, { status: 503 });
      case 3: throw new Error("provider-private-detail");
      default: return Response.json({ refresh_token: "synthetic-refresh" });
    }
  });
  const expected = [400, 429, 503, 502, 502];
  for (scenario = 0; scenario < expected.length; scenario++) {
    const res = await POST(request({ code, activitySlug: "weave", code_verifier: verifier }));
    assert.equal(res.status, expected[scenario]);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.doesNotMatch(await res.text(), /synthetic-auth-code|synthetic-refresh|provider-private-detail|a{64}/);
    assert.equal(mock.mock.callCount(), scenario + 1);
  }
});
