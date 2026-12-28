import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { NextRequest } from "next/server";

// Env must exist before route modules read it (config is read lazily per
// request, but keep this deterministic and secret-free).
process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "123456789012345678";
process.env.MUEL_ADMIN_SESSION_SECRET = "test-only-session-secret-0123456789abcdef";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
delete process.env.MUEL_DISCORD_BOT_TOKEN;
delete process.env.MUEL_ADMIN_ORIGIN;
delete process.env.NEXT_PUBLIC_SITE_URL;

const ADMIN_GUILD = "111111111111111111";
const MEMBER_GUILD = "222222222222222222";
const USER_ID = "333333333333333333";
const CHANNEL_ID = "444444444444444444";

async function sessionCookie() {
  const { sealValue, SESSION_COOKIE } = await import("../src/lib/admin/session");
  const sealed = sealValue(process.env.MUEL_ADMIN_SESSION_SECRET!, {
    v: 1,
    accessToken: "test-access-token",
    refreshToken: "test-refresh-token",
    expiresAt: Date.now() + 60 * 60 * 1000,
    scope: "identify guilds",
    user: { id: USER_ID, username: "admin", globalName: null, avatar: null },
  });
  return `${SESSION_COOKIE}=${sealed}`;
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
  const { isGuildAdmin, adminVia } = await import("../src/lib/admin/session");
  const guild = (permissions: string, owner = false) => ({
    id: ADMIN_GUILD, name: "g", icon: null, owner, permissions,
  });
  assert.equal(isGuildAdmin(guild("0", true)), true);
  assert.equal(adminVia(guild("0", true)), "owner");
  assert.equal(isGuildAdmin(guild("8")), true);
  assert.equal(adminVia(guild("8")), "administrator");
  assert.equal(isGuildAdmin(guild("32")), true);
  assert.equal(adminVia(guild("32")), "manage_guild");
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
});

test("guild list returns only administered guilds; settings writes are gated and scoped", async t => {
  const { GET: listGuilds } = await import("../src/app/api/admin/guilds/route");
  const { PUT: saveSetting } = await import("../src/app/api/admin/guilds/[guildId]/settings/route");
  const cookie = await sessionCookie();
  const supabaseWrites: Record<string, unknown>[] = [];

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "discord.com" && url.pathname.endsWith("/users/@me/guilds")) {
      return Response.json(discordGuilds());
    }
    if (url.hostname === "db.invalid") {
      const body = (await req.json()) as Record<string, unknown>;
      supabaseWrites.push(body);
      return Response.json({
        scope_type: body.scope_type, scope_id: body.scope_id,
        module_key: body.module_key, setting_key: body.setting_key,
        value: body.value, updated_by: body.updated_by, updated_at: body.updated_at,
      });
    }
    throw new Error(`unexpected fetch ${url.hostname}${url.pathname}`);
  });

  const list = await listGuilds(new NextRequest("https://app.invalid/api/admin/guilds", { headers: { cookie } }));
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.deepEqual(listBody.guilds.map((g: { id: string }) => g.id), [ADMIN_GUILD]);
  assert.equal(listBody.guilds[0].via, "manage_guild");
  assert.equal(listBody.guilds[0].botPresent, null);

  const put = (guildId: string, data: unknown, headers: Record<string, string> = {}) =>
    saveSetting(
      new NextRequest(`https://app.invalid/api/admin/guilds/${guildId}/settings`, {
        method: "PUT",
        headers: { cookie, origin: "https://app.invalid", "content-type": "application/json", ...headers },
        body: JSON.stringify(data),
      }),
      { params: Promise.resolve({ guildId }) },
    );

  // Cross-origin and non-admin guild are rejected before any write.
  assert.equal((await put(ADMIN_GUILD, { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false }, { origin: "https://other.invalid" })).status, 403);
  assert.equal((await put(MEMBER_GUILD, { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false })).status, 403);
  // Registry validation: unknown module, wrong scope, wrong value shape,
  // and writing another user's personal layer.
  assert.equal((await put(ADMIN_GUILD, { scopeType: "guild", moduleKey: "nope", settingKey: "enabled", value: true })).status, 400);
  assert.equal((await put(ADMIN_GUILD, { scopeType: "user", moduleKey: "commands", settingKey: "enabled", value: true })).status, 400);
  assert.equal((await put(ADMIN_GUILD, { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: "yes" })).status, 400);
  assert.equal((await put(ADMIN_GUILD, { scopeType: "user", scopeId: "999999999999999999", moduleKey: "notifications", settingKey: "delivery", value: "dm" })).status, 400);
  assert.equal(supabaseWrites.length, 0);

  // Channel-type designation without a bot token saves with a warning.
  const saved = await put(ADMIN_GUILD, {
    scopeType: "channel", scopeId: CHANNEL_ID,
    moduleKey: "channels", settingKey: "type", value: "logs",
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.ok(savedBody.warnings.includes("channel_unverified"));
  assert.equal(supabaseWrites.length, 1);
  assert.equal(supabaseWrites[0].guild_id, ADMIN_GUILD);
  assert.equal(supabaseWrites[0].scope_id, CHANNEL_ID);
  assert.equal(supabaseWrites[0].updated_by, USER_ID);

  // Personal layer scope id is derived from the session.
  const personal = await put(ADMIN_GUILD, {
    scopeType: "user", moduleKey: "notifications", settingKey: "delivery", value: "dm",
  });
  assert.equal(personal.status, 200);
  assert.equal(supabaseWrites[1].scope_id, USER_ID);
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
});

test("bot presence is per-guild and unknown stays unknown", async t => {
  const { fetchBotPresence } = await import("../src/lib/admin/session");
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(new Request(input).url);
    if (url.pathname.endsWith(`/${ADMIN_GUILD}`)) return Response.json({ id: ADMIN_GUILD });
    if (url.pathname.endsWith(`/${MEMBER_GUILD}`)) return new Response(null, { status: 404 });
    return new Response(null, { status: 503 });
  });
  const presence = await fetchBotPresence("test-bot-token", [ADMIN_GUILD, MEMBER_GUILD, CHANNEL_ID]);
  assert.equal(presence.get(ADMIN_GUILD), true);
  assert.equal(presence.get(MEMBER_GUILD), false);
  assert.equal(presence.get(CHANNEL_ID), null);
});

test("bot check: unknown channel list warns instead of rejecting; non-member fails closed", async t => {
  const { PUT: saveSetting } = await import("../src/app/api/admin/guilds/[guildId]/settings/route");
  const cookie = await sessionCookie();
  const supabaseWrites: Record<string, unknown>[] = [];
  let memberMissing = false;
  process.env.MUEL_DISCORD_BOT_TOKEN = "test-bot-token";
  t.after(() => {
    delete process.env.MUEL_DISCORD_BOT_TOKEN;
  });

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "db.invalid") {
      const body = (await req.json()) as Record<string, unknown>;
      supabaseWrites.push(body);
      return Response.json({
        scope_type: body.scope_type, scope_id: body.scope_id,
        module_key: body.module_key, setting_key: body.setting_key,
        value: body.value, updated_by: body.updated_by, updated_at: body.updated_at,
      });
    }
    if (url.pathname.endsWith("/users/@me/guilds")) return Response.json(discordGuilds());
    if (url.pathname.endsWith(`/guilds/${ADMIN_GUILD}`)) {
      return Response.json({ id: ADMIN_GUILD, owner_id: "999999999999999999" });
    }
    if (url.pathname.endsWith(`/members/${USER_ID}`)) {
      return memberMissing
        ? new Response(null, { status: 404 })
        : Response.json({ roles: [] });
    }
    if (url.pathname.endsWith("/roles")) {
      // @everyone (id = guild id) carries MANAGE_GUILD.
      return Response.json([{ id: ADMIN_GUILD, permissions: "32" }]);
    }
    if (url.pathname.endsWith("/channels")) return new Response(null, { status: 503 });
    throw new Error(`unexpected fetch ${url.hostname}${url.pathname}`);
  });

  const put = (data: unknown) =>
    saveSetting(
      new NextRequest(`https://app.invalid/api/admin/guilds/${ADMIN_GUILD}/settings`, {
        method: "PUT",
        headers: { cookie, origin: "https://app.invalid", "content-type": "application/json" },
        body: JSON.stringify(data),
      }),
      { params: Promise.resolve({ guildId: ADMIN_GUILD }) },
    );

  // Channels could not be listed: the write is unverified, not rejected
  // as channel_not_in_guild.
  const saved = await put({
    scopeType: "channel", scopeId: CHANNEL_ID,
    moduleKey: "channels", settingKey: "type", value: "logs",
  });
  assert.equal(saved.status, 200);
  assert.ok((await saved.json()).warnings.includes("channel_unverified"));
  assert.equal(supabaseWrites.length, 1);

  // Bot confirms the user is not a member anymore: fail closed even
  // though the OAuth guild snapshot still says admin.
  memberMissing = true;
  const denied = await put({
    scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false,
  });
  assert.equal(denied.status, 403);
  assert.equal(supabaseWrites.length, 1);
});

test("refresh: transient Discord failure keeps the session, invalid grant clears it", async t => {
  const { getAdminConfig, resolveSession, sealValue, SESSION_COOKIE } =
    await import("../src/lib/admin/session");
  const config = getAdminConfig()!;
  const cookieFor = (expiresAt: number) =>
    `${SESSION_COOKIE}=${sealValue(config.sessionSecret, {
      v: 1,
      accessToken: "test-access-token",
      refreshToken: "test-refresh-token",
      expiresAt,
      scope: "identify guilds",
      user: { id: USER_ID, username: "admin", globalName: null, avatar: null },
    })}`;
  const req = (cookie: string) =>
    new NextRequest("https://app.invalid/api/admin/me", { headers: { cookie } });

  let tokenStatus = 503;
  t.mock.method(globalThis, "fetch", async () =>
    tokenStatus === 200
      ? Response.json({
          access_token: "rotated-access", refresh_token: "rotated-refresh",
          expires_in: 604800, scope: "identify guilds", token_type: "Bearer",
        })
      : new Response(null, { status: tokenStatus }),
  );

  // Expired + Discord down: no session this request, cookie preserved
  // so the next request can retry instead of forcing a fresh login.
  const expired = cookieFor(Date.now() - 1000);
  assert.deepEqual(await resolveSession(req(expired), config), { session: null, cookie: null });

  // Still valid (inside the 60s refresh window) + Discord down: the
  // current access token keeps working.
  const soon = cookieFor(Date.now() + 30_000);
  const kept = await resolveSession(req(soon), config);
  assert.equal(kept.session?.accessToken, "test-access-token");
  assert.equal(kept.cookie, null);

  // Invalid grant (revoked, or Public Client off): clear the cookie.
  tokenStatus = 400;
  assert.deepEqual(await resolveSession(req(expired), config), { session: null, cookie: "clear" });

  // Successful refresh rotates both tokens and asks for a cookie rewrite.
  tokenStatus = 200;
  const rotated = await resolveSession(req(expired), config);
  assert.equal(rotated.session?.accessToken, "rotated-access");
  assert.equal(rotated.session?.refreshToken, "rotated-refresh");
  assert.equal(rotated.cookie, "set");
});
