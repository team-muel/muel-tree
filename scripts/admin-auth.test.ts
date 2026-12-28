import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";

// Env must exist before route modules read it (config is read lazily per
// request, but keep this deterministic and secret-free).
process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "123456789012345678";
process.env.MUEL_ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
process.env.MUEL_DISCORD_BOT_TOKEN = "test-bot-token";
delete process.env.MUEL_ADMIN_ORIGIN;
delete process.env.NEXT_PUBLIC_SITE_URL;

const ADMIN_GUILD = "111111111111111111";
const MEMBER_GUILD = "222222222222222222";
const USER_ID = "333333333333333333";
const ADMIN_ROLE = "666666666666666666";
const CHANNEL_ID = "444444444444444444";

async function sessionCookie(overrides: Record<string, unknown> = {}) {
  const { sealValue, SESSION_COOKIE } = await import("../src/lib/admin/session");
  const sealed = sealValue(process.env.MUEL_ADMIN_SESSION_SECRET!, {
    v: 2,
    expiresAt: Date.now() + 10 * 60 * 1000,
    user: { id: USER_ID, username: "admin", globalName: null, avatar: null },
    guildIds: [ADMIN_GUILD, MEMBER_GUILD],
    ...overrides,
  });
  return `${SESSION_COOKIE}=${sealed}`;
}

/** Synthetic Discord bot API + settings store. Mutate `state` between calls. */
function mockServices(t: TestContext) {
  const state = {
    writes: [] as Record<string, unknown>[],
    deletes: 0,
    memberRoles: [ADMIN_ROLE] as string[],
    member: 200, guild: 200, channels: 200,
    ownerId: "999999999999999999",
    adminRolePermissions: "32",
  };
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "db.invalid") {
      if (req.method === "DELETE") { state.deletes++; return new Response(null, { status: 204 }); }
      if (req.method === "GET") return Response.json([]);
      const body = (await req.json()) as Record<string, unknown>;
      state.writes.push(body);
      return Response.json(body);
    }
    assert.equal(url.hostname, "discord.com");
    assert.equal(req.headers.get("authorization"), "Bot test-bot-token");
    const [, guildId, rest] = url.pathname.match(/\/guilds\/(\d+)(.*)$/)!;
    if (rest === "/channels") {
      return state.channels === 200
        ? Response.json([{ id: CHANNEL_ID, name: "logs", type: 0, position: 0 }])
        : new Response(null, { status: state.channels });
    }
    if (rest === `/members/${USER_ID}`) {
      return state.member === 200
        ? Response.json({ roles: guildId === ADMIN_GUILD ? state.memberRoles : [] })
        : new Response(null, { status: state.member });
    }
    assert.equal(rest, "");
    if (state.guild !== 200) return new Response(null, { status: state.guild });
    return Response.json({
      id: guildId, name: `Guild ${guildId[0]}`, icon: null, owner_id: state.ownerId,
      roles: [
        { id: guildId, permissions: "0" },
        { id: ADMIN_ROLE, permissions: state.adminRolePermissions },
        { id: "777777777777777777", permissions: "8" }, // admin role the user does not hold
      ],
    });
  });
  return state;
}

async function putSetting(cookie: string, guildId: string, data: unknown, origin = "https://app.invalid") {
  const { PUT } = await import("../src/app/api/admin/guilds/[guildId]/settings/route");
  return PUT(
    new NextRequest(`https://app.invalid/api/admin/guilds/${guildId}/settings`, {
      method: "PUT",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
    { params: Promise.resolve({ guildId }) },
  );
}

function discordGuilds() {
  return [
    { id: ADMIN_GUILD, name: "Admin Guild", icon: null, owner: false, permissions: "32" },
    { id: MEMBER_GUILD, name: "Member Guild", icon: null, owner: false, permissions: "0" },
  ];
}

test("PKCE pair is S256 and sealed cookies reject tampering", async () => {
  const { createPkcePair, sealValue, unsealValue } = await import("../src/lib/admin/session");
  const { verifier, challenge } = createPkcePair();
  assert.match(verifier, /^[A-Za-z0-9\-._~]{43,128}$/);
  assert.equal(challenge, createHash("sha256").update(verifier, "ascii").digest("base64url"));

  const sealed = sealValue("secret-one-secret-one-secret-one-1234", { hello: "world" });
  assert.deepEqual(unsealValue("secret-one-secret-one-secret-one-1234", sealed), { hello: "world" });
  assert.equal(unsealValue("secret-two-secret-two-secret-two-1234", sealed), null);
  const [iv, tag, body] = sealed.split(".");
  const tampered = [iv, tag, Buffer.from("forged").toString("base64url")].join(".");
  assert.equal(unsealValue("secret-one-secret-one-secret-one-1234", tampered), null);
  assert.ok(body.length > 0);
});

test("admin gate: owner, administrator, manage_guild; big bitfields stay exact", async () => {
  const { isGuildAdmin } = await import("../src/lib/admin/session");
  const guild = (permissions: string, owner = false) => ({
    id: ADMIN_GUILD, name: "g", icon: null, owner, permissions,
  });
  assert.equal(isGuildAdmin(guild("0", true)), true);
  assert.equal(isGuildAdmin(guild("8")), true);
  assert.equal(isGuildAdmin(guild("32")), true);
  assert.equal(isGuildAdmin(guild("0")), false);
  assert.equal(isGuildAdmin(guild("not-a-number")), false);
  // Bits far above 2^53 must not alias into the admin bits via Number.
  const huge = (BigInt(1) << BigInt(60)).toString();
  assert.equal(isGuildAdmin(guild(huge)), false);
  assert.equal(isGuildAdmin(guild((BigInt(huge) | BigInt(32)).toString())), true);
});

test("three-layer resolution honors per-setting precedence and defaults", async () => {
  const { getSettingDefinition, resolveSetting } = await import("../src/config/admin-modules");
  const row = (scopeType: "guild" | "channel" | "user", scopeId: string, value: boolean | string, moduleKey = "notifications", settingKey = "enabled") => ({
    scopeType, scopeId, moduleKey, settingKey, value, updatedBy: USER_ID, updatedAt: "2026-12-28T00:00:00Z",
  });
  const context = { guildId: ADMIN_GUILD, channelId: CHANNEL_ID, userId: USER_ID };

  const enabled = getSettingDefinition("notifications", "enabled")!;
  // Gating: channel wins over user wins over guild.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, true), row("user", USER_ID, true), row("channel", CHANNEL_ID, false)], context),
    { value: false, source: "channel" },
  );
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, false), row("user", USER_ID, true)], context),
    { value: true, source: "user" },
  );
  assert.deepEqual(resolveSetting(enabled, "notifications", [], context), { value: false, source: "default" });
  // Another user's row and another channel's row never resolve here.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("user", "999999999999999999", true), row("channel", "888888888888888888", true)], context),
    { value: false, source: "default" },
  );

  const delivery = getSettingDefinition("notifications", "delivery")!;
  // Preference: user wins over guild.
  assert.deepEqual(
    resolveSetting(delivery, "notifications", [
      row("guild", ADMIN_GUILD, "channel", "notifications", "delivery"),
      row("user", USER_ID, "dm", "notifications", "delivery"),
    ], context),
    { value: "dm", source: "user" },
  );

  const channelType = getSettingDefinition("channels", "type")!;
  assert.deepEqual(
    resolveSetting(channelType, "channels", [row("channel", CHANNEL_ID, "logs", "channels", "type")], context),
    { value: "logs", source: "channel" },
  );
});

test("login redirects to Discord with PKCE S256, identify+guilds, no secret", async () => {
  const { GET } = await import("../src/app/api/admin/auth/login/route");
  const res = await GET(new NextRequest("https://app.invalid/api/admin/auth/login"));
  assert.equal(res.status, 307);
  const url = new URL(res.headers.get("location")!);
  assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(url.searchParams.get("scope"), "identify guilds");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("code_challenge"));
  assert.ok(url.searchParams.get("state"));
  assert.equal(url.searchParams.get("redirect_uri"), "https://app.invalid/api/admin/auth/callback");
  assert.doesNotMatch(url.toString(), /client_secret|guilds\.members\.read/);
  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /muel_admin_oauth_pending=/);
  assert.match(cookie, /HttpOnly/i);
});

test("callback rejects state mismatch before any token exchange", async t => {
  const { GET } = await import("../src/app/api/admin/auth/callback/route");
  const fetchMock = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("must not be called");
  });
  const res = await GET(new NextRequest("https://app.invalid/api/admin/auth/callback?code=sensitive-code&state=wrong"));
  assert.equal(res.status, 307);
  const location = res.headers.get("location") ?? "";
  assert.match(location, /error=invalid_state/);
  assert.doesNotMatch(location, /sensitive-code/);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("callback exchanges with code_verifier only and seals the session", async t => {
  const { GET: login } = await import("../src/app/api/admin/auth/login/route");
  const { GET: callback } = await import("../src/app/api/admin/auth/callback/route");

  const loginRes = await login(new NextRequest("https://app.invalid/api/admin/auth/login"));
  const state = new URL(loginRes.headers.get("location")!).searchParams.get("state")!;
  const pendingCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0];

  const tokenBodies: URLSearchParams[] = [];
  let guildsStatus = 200;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname.endsWith("/oauth2/token")) {
      tokenBodies.push(new URLSearchParams(String(init?.body)));
      return Response.json({
        access_token: "issued-access", refresh_token: "issued-refresh",
        expires_in: 604800, scope: "identify guilds", token_type: "Bearer",
      });
    }
    if (url.pathname.endsWith("/users/@me")) {
      return Response.json({ id: USER_ID, username: "admin", global_name: null, avatar: null });
    }
    if (url.pathname.endsWith("/users/@me/guilds")) {
      return guildsStatus === 200 ? Response.json(discordGuilds()) : new Response(null, { status: guildsStatus });
    }
    throw new Error(`unexpected fetch ${url.pathname}`);
  });

  const res = await callback(new NextRequest(
    `https://app.invalid/api/admin/auth/callback?code=auth-code&state=${state}&iss=https://discord.com`,
    { headers: { cookie: pendingCookie } },
  ));
  assert.equal(res.status, 307);
  assert.equal(new URL(res.headers.get("location")!).pathname, "/admin");
  assert.equal(tokenBodies.length, 1);
  assert.equal(tokenBodies[0].get("grant_type"), "authorization_code");
  assert.ok(tokenBodies[0].get("code_verifier"));
  assert.equal(tokenBodies[0].get("client_secret"), null);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /muel_admin_session=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.doesNotMatch(setCookie, /issued-access|issued-refresh/);

  // No Discord token survives login, even inside the sealed cookie, and the
  // week-long token lifetime does not stretch the 30-minute session.
  const { SESSION_COOKIE, unsealValue } = await import("../src/lib/admin/session");
  const sealed = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))![1];
  const session = unsealValue<Record<string, unknown>>(process.env.MUEL_ADMIN_SESSION_SECRET!, sealed)!;
  assert.deepEqual(Object.keys(session).sort(), ["expiresAt", "guildIds", "user", "v"]);
  assert.doesNotMatch(JSON.stringify(session), /issued-access|issued-refresh/);
  assert.deepEqual(session.guildIds, [ADMIN_GUILD]);
  assert.ok((session.expiresAt as number) <= Date.now() + 30 * 60 * 1000);

  // An unreadable guild list is a failed login, not "no servers".
  guildsStatus = 503;
  const failed = await callback(new NextRequest(
    `https://app.invalid/api/admin/auth/callback?code=auth-code&state=${state}`,
    { headers: { cookie: pendingCookie } },
  ));
  assert.match(failed.headers.get("location")!, /error=exchange_failed/);
  assert.doesNotMatch(failed.headers.get("set-cookie") ?? "", /muel_admin_session=/);
});

test("guild list keeps only guilds where live roles say admin and reports unchecked ones", async t => {
  const { GET } = await import("../src/app/api/admin/guilds/route");
  const state = mockServices(t);
  const cookie = await sessionCookie();
  const list = async () =>
    (await GET(new NextRequest("https://app.invalid/api/admin/guilds", { headers: { cookie } }))).json();

  // MEMBER_GUILD was in the session but live roles there carry nothing.
  const first = await list();
  assert.deepEqual(first.guilds.map((g: { id: string; via: string }) => [g.id, g.via]), [[ADMIN_GUILD, "manage_guild"]]);
  assert.equal(first.unchecked, 0);

  state.guild = 503;
  assert.deepEqual(await list(), { guilds: [], unchecked: 2 });
  state.guild = 404; // bot is not installed
  assert.deepEqual(await list(), { guilds: [], unchecked: 0 });
});

test("settings writes are gated by origin, session, live roles, and the registry", async t => {
  const state = mockServices(t);
  const cookie = await sessionCookie();
  const ok = { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false };

  assert.equal((await putSetting(cookie, ADMIN_GUILD, ok, "https://other.invalid")).status, 403);
  assert.equal((await putSetting("", ADMIN_GUILD, ok)).status, 401);
  assert.equal((await putSetting(await sessionCookie({ expiresAt: Date.now() - 1 }), ADMIN_GUILD, ok)).status, 401);
  assert.equal((await putSetting(await sessionCookie({ v: 1, accessToken: "old" }), ADMIN_GUILD, ok)).status, 401);
  assert.equal((await putSetting(await sessionCookie({ guildIds: [] }), ADMIN_GUILD, ok)).status, 403);
  assert.equal((await putSetting(cookie, MEMBER_GUILD, ok)).status, 403);
  // Registry validation: unknown module, wrong scope, wrong value shape,
  // and writing another user's personal layer.
  assert.equal((await putSetting(cookie, ADMIN_GUILD, { ...ok, moduleKey: "nope" })).status, 400);
  assert.equal((await putSetting(cookie, ADMIN_GUILD, { ...ok, scopeType: "user" })).status, 400);
  assert.equal((await putSetting(cookie, ADMIN_GUILD, { ...ok, value: "yes" })).status, 400);
  const personal = { scopeType: "user", moduleKey: "notifications", settingKey: "delivery", value: "dm" };
  assert.equal((await putSetting(cookie, ADMIN_GUILD, { ...personal, scopeId: "999999999999999999" })).status, 400);
  assert.equal(state.writes.length, 0);

  assert.equal((await putSetting(cookie, ADMIN_GUILD, ok)).status, 200);
  assert.equal(state.writes[0].guild_id, ADMIN_GUILD);
  assert.equal(state.writes[0].updated_by, USER_ID);
  // Personal layer scope id is derived from the session.
  assert.equal((await putSetting(cookie, ADMIN_GUILD, personal)).status, 200);
  assert.equal(state.writes[1].scope_id, USER_ID);
});

test("losing the role, leaving, bot removal, or a Discord outage refuses the next request", async t => {
  const state = mockServices(t);
  const cookie = await sessionCookie();
  const save = async () => {
    const res = await putSetting(cookie, ADMIN_GUILD, { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false });
    return [res.status, (await res.json()).error];
  };
  assert.deepEqual(await save(), [200, undefined]);
  state.memberRoles = [];
  assert.deepEqual(await save(), [403, "not_guild_admin"]);
  state.ownerId = USER_ID;
  assert.deepEqual(await save(), [200, undefined]);
  state.ownerId = "999999999999999999";
  state.memberRoles = [ADMIN_ROLE];
  state.adminRolePermissions = "16"; // role kept, permission removed
  assert.deepEqual(await save(), [403, "not_guild_admin"]);
  state.adminRolePermissions = "8";
  assert.deepEqual(await save(), [200, undefined]);
  state.member = 404;
  assert.deepEqual(await save(), [403, "not_guild_admin"]);
  state.member = 503;
  assert.deepEqual(await save(), [502, "discord_unavailable"]);
  state.member = 200;
  state.guild = 404;
  assert.deepEqual(await save(), [403, "bot_absent"]);
  assert.equal(state.writes.length, 3);
});

test("channel rows need a channel that is really in the guild", async t => {
  const state = mockServices(t);
  const cookie = await sessionCookie();
  const save = async (scopeId: string, value: string | null) =>
    (await putSetting(cookie, ADMIN_GUILD, { scopeType: "channel", scopeId, moduleKey: "channels", settingKey: "type", value })).status;
  assert.equal(await save(CHANNEL_ID, "logs"), 200);
  assert.equal(await save("555555555555555555", "logs"), 400);
  state.channels = 503;
  assert.equal(await save(CHANNEL_ID, "logs"), 502);
  assert.equal(state.writes.length, 1);
  // A deleted channel's leftover row can still be cleared.
  assert.equal(await save("555555555555555555", null), 200);
  assert.equal(state.deletes, 1);
});

test("config treats blank env as unset and validates client id / pinned origin", async () => {
  const { getAdminConfig, missingAdminEnv, safeReturnTo } = await import("../src/lib/admin/session");
  const saved = { ...process.env };
  try {
    // Blank primary client id must not shadow the Weave fallback, and a
    // pinned origin with a path normalizes to the bare origin.
    process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "  ";
    process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID = "123456789012345678";
    process.env.MUEL_ADMIN_ORIGIN = "";
    process.env.NEXT_PUBLIC_SITE_URL = "https://app.invalid/some/path/";
    const config = getAdminConfig();
    assert.equal(config?.clientId, "123456789012345678");
    assert.equal(config?.pinnedOrigin, "https://app.invalid");
    assert.deepEqual(missingAdminEnv(), []);

    // A scheme-less origin would produce a malformed redirect_uri: fail
    // closed and name the env vars to fix (names only).
    process.env.MUEL_ADMIN_ORIGIN = "app.invalid";
    assert.equal(getAdminConfig(), null);
    assert.ok(missingAdminEnv().some((name) => name.startsWith("MUEL_ADMIN_ORIGIN")));

    process.env.MUEL_ADMIN_ORIGIN = "";
    process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "not-a-snowflake";
    assert.equal(getAdminConfig(), null);
    assert.ok(missingAdminEnv().includes("NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID"));

    // No bot token means no live authority: setup state, never OAuth-only.
    process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "123456789012345678";
    process.env.MUEL_DISCORD_BOT_TOKEN = " ";
    assert.equal(getAdminConfig(), null);
    assert.deepEqual(missingAdminEnv(), ["MUEL_DISCORD_BOT_TOKEN"]);
  } finally {
    process.env = saved;
  }

  assert.equal(safeReturnTo("/admin"), "/admin");
  assert.equal(safeReturnTo("/admin?guild=1"), "/admin?guild=1");
  assert.equal(safeReturnTo("/administrator"), "/admin");
  assert.equal(safeReturnTo("//evil.invalid/admin"), "/admin");
  assert.equal(safeReturnTo("/admin\\@evil.invalid"), "/admin");
  assert.equal(safeReturnTo(null), "/admin");
});

test("guild pagination follows the raw page, not the parsed batch", async t => {
  const { fetchUserGuilds } = await import("../src/lib/admin/session");
  const base = BigInt("100000000000000000");
  const pageOne = Array.from({ length: 200 }, (_, i) => ({
    id: (base + BigInt(i)).toString(),
    // One malformed entry mid-page must not look like a short final page.
    name: i === 57 ? 42 : `Guild ${i}`,
    icon: null,
    owner: false,
    permissions: "0",
  }));
  const afters: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(new Request(input).url);
    afters.push(url.searchParams.get("after"));
    return afters.length === 1
      ? Response.json(pageOne)
      : Response.json([{ id: ADMIN_GUILD, name: "Last", icon: null, owner: true, permissions: "0" }]);
  });
  const guilds = await fetchUserGuilds("test-access-token");
  assert.equal(guilds?.length, 200); // 199 parsed from page one + 1 from page two
  assert.equal(afters[1], (base + BigInt(199)).toString());

  // A later page failing makes the list unknown, not shorter.
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++calls === 1 ? Response.json(pageOne) : new Response(null, { status: 503 }));
  assert.equal(await fetchUserGuilds("test-access-token"), null);
});
