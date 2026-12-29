import assert from "node:assert/strict";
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
const OTHER_CHANNEL_ID = "555555555555555555";

// ── Fake PostgREST ──────────────────────────────────────────────────────────
// One shared in-memory database behind every fetch, so two store
// instances (or a login on one "instance" and a callback on another)
// see the same rows — the cross-instance property the real Supabase
// store provides. DELETE with filters removes and returns rows in one
// synchronous step, mirroring the atomic DELETE ... RETURNING.

type Row = Record<string, unknown>;

class FakeDb {
  tables = new Map<string, Row[]>();
  settingsWrites: Row[] = [];
  settingsDeletes = 0;
  settingsReads = 0;
  failSessionDelete = false;

  rows(table: string): Row[] {
    let rows = this.tables.get(table);
    if (!rows) {
      rows = [];
      this.tables.set(table, rows);
    }
    return rows;
  }

  dump(): string {
    return JSON.stringify([...this.tables.entries()]);
  }

  private matches(row: Row, params: URLSearchParams): boolean {
    for (const [key, value] of params.entries()) {
      if (key === "select" || key === "on_conflict" || key === "order") continue;
      if (key === "or") {
        // Settings list filter: guild/channel rows plus the caller's own
        // user rows.
        const userId = /scope_id\.eq\.(\d+)/.exec(value)?.[1];
        const ok =
          row.scope_type === "guild" ||
          row.scope_type === "channel" ||
          (row.scope_type === "user" && row.scope_id === userId);
        if (!ok) return false;
        continue;
      }
      const dot = value.indexOf(".");
      const op = value.slice(0, dot);
      const operand = value.slice(dot + 1);
      const cell = String(row[key] ?? "");
      if (op === "eq" && cell !== operand) return false;
      if (op === "gt" && !(cell > operand)) return false;
      if (op === "lt" && !(cell < operand)) return false;
    }
    return true;
  }

  async handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const table = url.pathname.split("/").pop()!;
    const rows = this.rows(table);
    const single = (req.headers.get("accept") ?? "").includes("vnd.pgrst.object");

    if (req.method === "POST") {
      const body = (await req.json()) as Row | Row[];
      const incoming = Array.isArray(body) ? body : [body];
      const saved: Row[] = [];
      for (const row of incoming) {
        if (table === "muel_admin_settings") {
          this.settingsWrites.push(row);
          const key = (r: Row) =>
            [r.guild_id, r.scope_type, r.scope_id, r.module_key, r.setting_key].join(":");
          const existing = rows.findIndex((r) => key(r) === key(row));
          if (existing >= 0) rows[existing] = row;
          else rows.push(row);
        } else {
          rows.push(row);
        }
        saved.push(row);
      }
      if ((req.headers.get("prefer") ?? "").includes("return=representation")) {
        return Response.json(single ? saved[0] : saved);
      }
      return new Response(null, { status: 201 });
    }

    if (req.method === "GET") {
      if (table === "muel_admin_settings") this.settingsReads++;
      const found = rows.filter((row) => this.matches(row, url.searchParams));
      if (single) {
        if (found.length === 0) {
          return Response.json({ code: "PGRST116", message: "no rows" }, { status: 406 });
        }
        return Response.json(found[0]);
      }
      return Response.json(found);
    }

    if (req.method === "DELETE") {
      if (table === "muel_admin_sessions" && this.failSessionDelete) {
        return new Response(null, { status: 503 });
      }
      const kept: Row[] = [];
      const removed: Row[] = [];
      for (const row of rows) {
        (this.matches(row, url.searchParams) ? removed : kept).push(row);
      }
      this.tables.set(table, kept);
      if (table === "muel_admin_settings" && removed.length > 0) this.settingsDeletes++;
      if ((req.headers.get("prefer") ?? "").includes("return=representation")) {
        return Response.json(removed);
      }
      return new Response(null, { status: 204 });
    }

    throw new Error(`unexpected fake-db method ${req.method}`);
  }
}

type DiscordHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function installFetch(t: { mock: { method: Function } }, db: FakeDb, discord: DiscordHandler) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "db.invalid") return db.handle(req);
    if (url.hostname === "discord.com") return discord(url, init);
    throw new Error(`unexpected fetch ${url.hostname}${url.pathname}`);
  });
}

function discordGuilds() {
  return [
    { id: ADMIN_GUILD, name: "Admin Guild", icon: null, owner: false, permissions: "32" },
    { id: MEMBER_GUILD, name: "Member Guild", icon: null, owner: false, permissions: "0" },
  ];
}

/** Discord mock for a verified bot in ADMIN_GUILD; knobs per test. */
function botDiscord(options: {
  channels?: "ok" | "unavailable";
  member?: "admin" | "non-member" | "demoted";
  guild?: "ok" | "absent" | "unavailable";
} = {}): DiscordHandler {
  return (url) => {
    if (url.pathname.endsWith("/users/@me/guilds")) return Response.json(discordGuilds());
    if (url.pathname.endsWith(`/guilds/${ADMIN_GUILD}`)) {
      if (options.guild === "absent") return new Response(null, { status: 404 });
      if (options.guild === "unavailable") return new Response(null, { status: 503 });
      return Response.json({ id: ADMIN_GUILD, owner_id: "999999999999999999" });
    }
    if (url.pathname.endsWith(`/members/${USER_ID}`)) {
      return options.member === "non-member"
        ? new Response(null, { status: 404 })
        : Response.json({ roles: [] });
    }
    if (url.pathname.endsWith("/roles")) {
      // @everyone (id = guild id) carries MANAGE_GUILD unless demoted.
      return Response.json([
        { id: ADMIN_GUILD, permissions: options.member === "demoted" ? "0" : "32" },
      ]);
    }
    if (url.pathname.endsWith("/channels")) {
      return options.channels === "unavailable"
        ? new Response(null, { status: 503 })
        : Response.json([
            { id: CHANNEL_ID, name: "logs", type: 0, parent_id: null, position: 0 },
          ]);
    }
    throw new Error(`unexpected discord fetch ${url.pathname}`);
  };
}

/** Create a real server session in the fake store; returns the cookie. */
async function sessionCookie(expiresAt = Date.now() + 30 * 60 * 1000) {
  const { createSupabaseAdminAuthStore } = await import("../src/lib/admin/auth-store");
  const { createOpaqueId } = await import("../src/lib/admin/seal");
  const { SESSION_COOKIE } = await import("../src/lib/admin/session");
  const sessionId = createOpaqueId();
  await createSupabaseAdminAuthStore(process.env.MUEL_ADMIN_SESSION_SECRET!).createSession(
    sessionId,
    {
      actorId: USER_ID,
      accessToken: "test-access-token",
      expiresAt,
      user: { id: USER_ID, username: "admin", globalName: null, avatar: null },
    },
  );
  return { cookie: `${SESSION_COOKIE}=${sessionId}`, sessionId };
}

function withBotToken(t: { after: Function }) {
  process.env.MUEL_DISCORD_BOT_TOKEN = "test-bot-token";
  t.after(() => {
    delete process.env.MUEL_DISCORD_BOT_TOKEN;
  });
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

async function getGuild(cookie: string, guildId: string) {
  const { GET } = await import("../src/app/api/admin/guilds/[guildId]/route");
  return GET(new NextRequest(`https://app.invalid/api/admin/guilds/${guildId}`, {
    headers: { cookie },
  }), { params: Promise.resolve({ guildId }) });
}

// ── Unit-level ──────────────────────────────────────────────────────────────

test("sealed store payloads reject tampering and wrong secrets", async () => {
  const { sealValue, unsealValue, createOpaqueId, isOpaqueId } =
    await import("../src/lib/admin/seal");
  const sealed = sealValue("secret-one-secret-one-secret-one-1234", { hello: "world" });
  assert.deepEqual(unsealValue("secret-one-secret-one-secret-one-1234", sealed), { hello: "world" });
  assert.equal(unsealValue("secret-two-secret-two-secret-two-1234", sealed), null);
  const [iv, tag, body] = sealed.split(".");
  const tampered = [iv, tag, Buffer.from("forged").toString("base64url")].join(".");
  assert.equal(unsealValue("secret-one-secret-one-secret-one-1234", tampered), null);
  assert.ok(body.length > 0);
  assert.equal(isOpaqueId(createOpaqueId()), true);
  assert.equal(isOpaqueId("too-short"), false);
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
  const huge = (BigInt(1) << BigInt(60)).toString();
  assert.equal(isGuildAdmin(guild(huge)), false);
  assert.equal(isGuildAdmin(guild((BigInt(huge) | BigInt(32)).toString())), true);
});

test("three-layer resolution: precedence, defaults, and the guild ceiling on gating settings", async () => {
  const { getSettingDefinition, resolveSetting } = await import("../src/config/admin-modules");
  const row = (scopeType: "guild" | "channel" | "user", scopeId: string, value: boolean | string, moduleKey = "notifications", settingKey = "enabled") => ({
    scopeType, scopeId, moduleKey, settingKey, value, updatedBy: USER_ID, updatedAt: "2026-12-28T00:00:00Z",
  });
  const context = { guildId: ADMIN_GUILD, channelId: CHANNEL_ID, userId: USER_ID };
  const enabled = getSettingDefinition("notifications", "enabled")!;

  // Guild on: channel opt-out wins over user and guild.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, true), row("user", USER_ID, true), row("channel", CHANNEL_ID, false)], context),
    { value: false, source: "channel" },
  );
  // Guild on: user opt-out wins over guild.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, true), row("user", USER_ID, false)], context),
    { value: false, source: "user" },
  );
  // Ceiling: guild explicitly off — channel and personal "on" cannot
  // re-enable the module.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, false), row("user", USER_ID, true), row("channel", CHANNEL_ID, true)], context),
    { value: false, source: "guild" },
  );
  // Ceiling: no guild row and the registry default is off — same result,
  // attributed to the default.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("user", USER_ID, true)], context),
    { value: false, source: "default" },
  );
  assert.deepEqual(resolveSetting(enabled, "notifications", [], context), { value: false, source: "default" });
  // Another user's row and another channel's row never resolve here.
  assert.deepEqual(
    resolveSetting(enabled, "notifications", [row("guild", ADMIN_GUILD, true), row("user", "999999999999999999", false), row("channel", "888888888888888888", false)], context),
    { value: true, source: "guild" },
  );

  // Commands default on at the guild layer: the ceiling is open, so a
  // channel may narrow (off) or confirm (on); guild off closes it.
  const commands = getSettingDefinition("commands", "enabled")!;
  assert.deepEqual(
    resolveSetting(commands, "commands", [row("channel", CHANNEL_ID, false, "commands")], context),
    { value: false, source: "channel" },
  );
  assert.deepEqual(
    resolveSetting(commands, "commands", [row("channel", CHANNEL_ID, true, "commands")], context),
    { value: true, source: "channel" },
  );
  assert.deepEqual(
    resolveSetting(commands, "commands", [row("guild", ADMIN_GUILD, false, "commands"), row("channel", CHANNEL_ID, true, "commands")], context),
    { value: false, source: "guild" },
  );

  // Non-gating preference keeps plain precedence (user wins over guild).
  const delivery = getSettingDefinition("notifications", "delivery")!;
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

test("layer editors show inherited values and preserve explicit local overrides", async () => {
  const { getSettingDefinition, resolveSetting, resolveSettingEditorValue } = await import("../src/config/admin-modules");
  const ctx = { guildId: ADMIN_GUILD, channelId: CHANNEL_ID, userId: USER_ID };
  const row = (scopeType: "guild" | "channel" | "user", scopeId: string, value: boolean | string, moduleKey = "notifications", settingKey = "enabled") => ({ scopeType, scopeId, value, moduleKey, settingKey, updatedBy: USER_ID, updatedAt: "2026-12-29T00:00:00Z" });
  const logs = getSettingDefinition("member-logs", "enabled")!;
  const guildOn = row("guild", ADMIN_GUILD, true, "member-logs");
  // Previously the missing channel override displayed false, and the first click saved true.
  const current = resolveSettingEditorValue(logs, "member-logs", [guildOn], ctx, "channel");
  assert.equal(current, true);
  assert.equal(current !== true, false);
  const enabled = getSettingDefinition("notifications", "enabled")!;
  const rows = [row("guild", ADMIN_GUILD, true), row("user", USER_ID, false)];
  assert.equal(resolveSettingEditorValue(enabled, "notifications", rows, ctx, "channel"), true);
  assert.equal(resolveSetting(enabled, "notifications", rows, ctx).value, false);
  const narrowerOn = [row("guild", ADMIN_GUILD, false), row("channel", CHANNEL_ID, true)];
  assert.equal(resolveSettingEditorValue(enabled, "notifications", narrowerOn, ctx, "guild"), false);
  assert.equal(resolveSettingEditorValue(enabled, "notifications", narrowerOn, ctx, "channel"), true);
  assert.equal(resolveSetting(enabled, "notifications", narrowerOn, ctx).value, false);
  const delivery = getSettingDefinition("notifications", "delivery")!;
  const parent = row("guild", ADMIN_GUILD, "dm", "notifications", "delivery");
  assert.equal(resolveSettingEditorValue(delivery, "notifications", [parent], ctx, "user"), "dm");
  assert.equal(resolveSettingEditorValue(delivery, "notifications", [parent, row("user", USER_ID, "channel", "notifications", "delivery")], ctx, "user"), "channel");
  assert.equal(resolveSettingEditorValue(delivery, "notifications", [], ctx, "user"), "channel");
});

test("config treats blank env as unset and validates client id / https pinned origin", async () => {
  const { getAdminConfig, missingAdminEnv, safeReturnTo } = await import("../src/lib/admin/session");
  const saved = { ...process.env };
  try {
    process.env.NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID = "  ";
    process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID = "123456789012345678";
    process.env.MUEL_ADMIN_ORIGIN = "";
    process.env.NEXT_PUBLIC_SITE_URL = "https://app.invalid/some/path/";
    const config = getAdminConfig();
    assert.equal(config?.clientId, "123456789012345678");
    assert.equal(config?.pinnedOrigin, "https://app.invalid");
    assert.deepEqual(missingAdminEnv(), []);

    // The web contract requires an https callback: http and scheme-less
    // origins fail closed and name the env vars to fix (names only).
    for (const bad of ["app.invalid", "http://localhost:3000"]) {
      process.env.MUEL_ADMIN_ORIGIN = bad;
      assert.equal(getAdminConfig(), null);
      assert.ok(missingAdminEnv().some((name) => name.startsWith("MUEL_ADMIN_ORIGIN")));
    }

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

test("guild pagination follows the raw page cursor across pages", async t => {
  const { fetchUserGuilds } = await import("../src/lib/admin/session");
  const base = BigInt("100000000000000000");
  const pageOne = Array.from({ length: 200 }, (_, i) => ({
    id: (base + BigInt(i)).toString(),
    name: `Guild ${i}`,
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
  assert.equal(guilds?.length, 201);
  assert.equal(afters[1], (base + BigInt(199)).toString());
});

test("guild list fails closed on an incomplete or malformed page", async t => {
  const { fetchUserGuilds } = await import("../src/lib/admin/session");
  const base = BigInt("100000000000000000");
  const fullPage = Array.from({ length: 200 }, (_, i) => ({
    id: (base + BigInt(i)).toString(),
    name: `Guild ${i}`,
    icon: null,
    owner: i === 0,
    permissions: "0",
  }));
  let handler: (call: number) => Response = () => new Response(null, { status: 503 });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => handler(++calls));

  // Second page unavailable: the first page's owner guild must not be
  // authorized from a partial list.
  handler = (call) =>
    call === 1 ? Response.json(fullPage) : new Response(null, { status: 503 });
  calls = 0;
  assert.equal(await fetchUserGuilds("test-access-token"), null);

  // Raw authorization fields are validated before normalization.
  const malformed: unknown[][] = [
    // owner with permissions missing / non-string / non-numeric
    [{ id: ADMIN_GUILD, name: "g", icon: null, owner: true }],
    [{ id: ADMIN_GUILD, name: "g", icon: null, owner: true, permissions: 32 }],
    [{ id: ADMIN_GUILD, name: "g", icon: null, owner: true, permissions: "admin" }],
    // owner not a boolean
    [{ id: ADMIN_GUILD, name: "g", icon: null, owner: "true", permissions: "0" }],
    // duplicate id, including one a malformed name would have hidden
    [
      { id: ADMIN_GUILD, name: "g", icon: null, owner: false, permissions: "32" },
      { id: ADMIN_GUILD, name: "h", icon: null, owner: false, permissions: "0" },
    ],
    [
      { id: ADMIN_GUILD, name: "g", icon: null, owner: false, permissions: "32" },
      { id: ADMIN_GUILD, name: 42, icon: null, owner: true, permissions: "0" },
    ],
  ];
  for (const page of malformed) {
    handler = () => Response.json(page);
    calls = 0;
    assert.equal(await fetchUserGuilds("test-access-token"), null);
  }

  // Duplicate id across pages.
  handler = (call) =>
    call === 1
      ? Response.json(fullPage)
      : Response.json([
          { id: fullPage[0].id, name: "again", icon: null, owner: true, permissions: "0" },
        ]);
  calls = 0;
  assert.equal(await fetchUserGuilds("test-access-token"), null);
});

test("guild enumeration rejects backward IDs, oversize pages, and invalid bitfields", async t => {
  const { fetchUserGuilds } = await import("../src/lib/admin/session");
  const start = BigInt("100000000000000000");
  const row = (id: bigint, permissions = "0") => ({ id: id.toString(), name: "fixture", owner: true, permissions, icon: null });
  const full = Array.from({ length: 200 }, (_, i) => row(start + BigInt(2000 + i)));
  let handler: (call: number) => Response;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => handler(++calls));
  handler = call => Response.json(call === 1 ? full : [row(start)]);
  assert.equal(await fetchUserGuilds("test-access-token"), null);
  calls = 0;
  handler = () => Response.json(Array.from({ length: 201 }, (_, i) => row(start + BigInt(i))));
  assert.equal(await fetchUserGuilds("test-access-token"), null);
  calls = 0;
  for (const bits of ["18446744073709551616", "1".repeat(21), "0\n"]) {
    handler = () => Response.json([row(start, bits)]);
    assert.equal(await fetchUserGuilds("test-access-token"), null);
  }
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

// ── Login / callback ────────────────────────────────────────────────────────

async function startLogin() {
  const { GET } = await import("../src/app/api/muel/admin/auth/login/route");
  const res = await GET(new NextRequest("https://app.invalid/api/muel/admin/auth/login"));
  assert.equal(res.status, 307);
  const url = new URL(res.headers.get("location")!);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { res, url, setCookie, pendingCookie: setCookie.split(";")[0] };
}

test("login stores the transaction server-side; cookie holds only an opaque 5-minute handle", async t => {
  const db = new FakeDb();
  installFetch(t, db, () => { throw new Error("discord must not be called"); });

  const { url, setCookie, pendingCookie } = await startLogin();
  assert.equal(url.origin + url.pathname, "https://discord.com/oauth2/authorize");
  assert.equal(url.searchParams.get("scope"), "identify guilds");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("code_challenge"));
  assert.equal(url.searchParams.get("redirect_uri"), "https://app.invalid/api/muel/admin/auth/callback");
  assert.doesNotMatch(url.toString(), /client_secret|guilds\.members\.read/);

  const handle = pendingCookie.split("=")[1];
  assert.match(handle, /^[A-Za-z0-9_-]{43}$/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Max-Age=300/i);
  // Neither state nor verifier is in the cookie or readable in the row:
  // the stored payload is sealed and keyed by hashes.
  const state = url.searchParams.get("state")!;
  assert.doesNotMatch(setCookie, new RegExp(state));
  assert.equal(db.rows("muel_admin_oauth_transactions").length, 1);
  assert.doesNotMatch(db.dump(), new RegExp(state));
  assert.doesNotMatch(db.dump(), new RegExp(handle));
});

function tokenDiscord(options: { scope?: string; expiresIn?: number } = {}) {
  const tokenBodies: URLSearchParams[] = [];
  const handler: DiscordHandler = (url, init) => {
    if (url.pathname.endsWith("/oauth2/token")) {
      tokenBodies.push(new URLSearchParams(String(init?.body)));
      return Response.json({
        access_token: "issued-access", refresh_token: "issued-refresh",
        expires_in: options.expiresIn ?? 604800,
        scope: options.scope ?? "identify guilds", token_type: "Bearer",
      });
    }
    if (url.pathname.endsWith("/users/@me")) {
      return Response.json({ id: USER_ID, username: "admin", global_name: null, avatar: null });
    }
    throw new Error(`unexpected discord fetch ${url.pathname}`);
  };
  return { handler, tokenBodies };
}

async function runCallback(query: string, pendingCookie: string) {
  const { GET } = await import("../src/app/api/muel/admin/auth/callback/route");
  return GET(new NextRequest(`https://app.invalid/api/muel/admin/auth/callback?${query}`, {
    headers: { cookie: pendingCookie },
  }));
}

test("callback: missing or wrong iss is rejected before consume/exchange; correct iss then succeeds once", async t => {
  const db = new FakeDb();
  const { handler, tokenBodies } = tokenDiscord();
  installFetch(t, db, handler);

  const { url, pendingCookie } = await startLogin();
  const state = url.searchParams.get("state")!;

  for (const query of [
    `code=auth-code&state=${state}`, // iss missing entirely
    `code=auth-code&state=${state}&iss=https://evil.invalid`,
  ]) {
    const res = await runCallback(query, pendingCookie);
    assert.equal(res.status, 307);
    assert.match(res.headers.get("location") ?? "", /error=invalid_issuer/);
    assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /muel_admin_session=[A-Za-z0-9_-]{43}/);
  }
  // Nothing was exchanged, no session exists, and the transaction was
  // not consumed by the rejected attempts.
  assert.equal(tokenBodies.length, 0);
  assert.equal(db.rows("muel_admin_sessions").length, 0);
  assert.equal(db.rows("muel_admin_oauth_transactions").length, 1);

  const ok = await runCallback(
    `code=auth-code&state=${state}&iss=https://discord.com`,
    pendingCookie,
  );
  assert.equal(new URL(ok.headers.get("location")!).pathname, "/admin");
  assert.equal(tokenBodies.length, 1);
  assert.equal(tokenBodies[0].get("grant_type"), "authorization_code");
  assert.ok(tokenBodies[0].get("code_verifier"));
  assert.equal(tokenBodies[0].get("client_secret"), null);
  assert.equal(tokenBodies[0].get("redirect_uri"), "https://app.invalid/api/muel/admin/auth/callback");

  // Session cookie is an opaque id capped at 30 minutes even though
  // Discord granted a 7-day token; neither token appears in the cookie
  // or readable in the store, and the refresh token is stored nowhere.
  const setCookie = ok.headers.get("set-cookie") ?? "";
  const sessionId = /muel_admin_session=([A-Za-z0-9_-]{43})/.exec(setCookie)?.[1];
  assert.ok(sessionId);
  assert.match(setCookie, /HttpOnly/i);
  const sessionCookieHeader = setCookie
    .split(/, (?=muel_admin_)/)
    .find((part) => part.startsWith("muel_admin_session=")) ?? "";
  const maxAge = Number(/Max-Age=(\d+)/.exec(sessionCookieHeader)?.[1]);
  assert.ok(maxAge > 0 && maxAge <= 1800, `session cookie Max-Age ${maxAge}`);
  assert.doesNotMatch(setCookie, /issued-access|issued-refresh/);
  assert.doesNotMatch(db.dump(), /issued-access|issued-refresh/);
  assert.equal(db.rows("muel_admin_sessions").length, 1);
  assert.equal(db.rows("muel_admin_oauth_transactions").length, 0);

  // Replay of the same callback cannot exchange again or mint a session.
  const replay = await runCallback(
    `code=auth-code&state=${state}&iss=https://discord.com`,
    pendingCookie,
  );
  assert.match(replay.headers.get("location") ?? "", /error=exchange_failed/);
  assert.equal(tokenBodies.length, 1);
  assert.equal(db.rows("muel_admin_sessions").length, 1);
});

test("callback: extra granted scope is rejected and creates no session", async t => {
  const db = new FakeDb();
  const { handler, tokenBodies } = tokenDiscord({ scope: "identify guilds email" });
  installFetch(t, db, handler);

  const { url, pendingCookie } = await startLogin();
  const state = url.searchParams.get("state")!;
  const res = await runCallback(
    `code=auth-code&state=${state}&iss=https://discord.com`,
    pendingCookie,
  );
  assert.match(res.headers.get("location") ?? "", /error=exchange_failed/);
  assert.equal(tokenBodies.length, 1); // exchanged, then scope-checked
  assert.equal(db.rows("muel_admin_sessions").length, 0);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /muel_admin_session=[A-Za-z0-9_-]{43}/);
});

test("pending transaction consume is atomic and single-use across store instances", async t => {
  const db = new FakeDb();
  installFetch(t, db, () => { throw new Error("discord must not be called"); });
  const { createSupabaseAdminAuthStore } = await import("../src/lib/admin/auth-store");
  const { createOpaqueId } = await import("../src/lib/admin/seal");
  const secret = process.env.MUEL_ADMIN_SESSION_SECRET!;
  // Two independent store instances over the same shared database,
  // standing in for two server instances.
  const instanceA = createSupabaseAdminAuthStore(secret);
  const instanceB = createSupabaseAdminAuthStore(secret);

  const handle = createOpaqueId();
  const state = createOpaqueId();
  await instanceA.createTransaction(handle, {
    state,
    verifier: createOpaqueId(),
    clientId: "123456789012345678",
    redirectUri: "https://app.invalid/api/muel/admin/auth/callback",
    expiresAt: Date.now() + 5 * 60 * 1000,
    returnTo: "/admin",
  });

  // A wrong state does not consume the transaction.
  assert.equal(await instanceB.consumeTransaction(handle, createOpaqueId()), null);
  // Concurrent consumes from both instances: exactly one wins.
  const results = await Promise.all([
    instanceA.consumeTransaction(handle, state),
    instanceB.consumeTransaction(handle, state),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results.find(Boolean)?.state, state);
  // And it stays consumed.
  assert.equal(await instanceA.consumeTransaction(handle, state), null);

  // Expired transactions cannot be consumed.
  const expiredHandle = createOpaqueId();
  await instanceA.createTransaction(expiredHandle, {
    state,
    verifier: createOpaqueId(),
    clientId: "123456789012345678",
    redirectUri: "https://app.invalid/api/muel/admin/auth/callback",
    expiresAt: Date.now() - 1000,
    returnTo: "/admin",
  });
  assert.equal(await instanceB.consumeTransaction(expiredHandle, state), null);
});

test("session: absolute expiry, no refresh, independent server-side invalidation", async t => {
  const db = new FakeDb();
  let tokenCalls = 0;
  installFetch(t, db, (url) => {
    if (url.pathname.endsWith("/oauth2/token/revoke")) return new Response(null, { status: 200 });
    if (url.pathname.endsWith("/oauth2/token")) tokenCalls++;
    throw new Error(`unexpected discord fetch ${url.pathname}`);
  });
  const { getAdminConfig, resolveSession } = await import("../src/lib/admin/session");
  const { createSupabaseAdminAuthStore } = await import("../src/lib/admin/auth-store");
  const config = getAdminConfig()!;
  const req = (cookie: string) =>
    new NextRequest("https://app.invalid/api/admin/me", { headers: { cookie } });

  // Live session resolves from the server store.
  const live = await sessionCookie();
  const resolved = await resolveSession(req(live.cookie), config);
  assert.equal(resolved.session?.actorId, USER_ID);
  assert.equal(resolved.cookie, null);

  // Expired session: gone, cookie cleared, and no refresh is attempted.
  const expired = await sessionCookie(Date.now() - 1000);
  assert.deepEqual(await resolveSession(req(expired.cookie), config), {
    session: null, cookie: "clear", storeUnavailable: false,
  });
  assert.equal(tokenCalls, 0);

  // Independent invalidation: deleting the row (another instance) kills
  // the session even though the browser still presents the cookie.
  await createSupabaseAdminAuthStore(config.sessionSecret).deleteSession(live.sessionId);
  assert.deepEqual(await resolveSession(req(live.cookie), config), {
    session: null, cookie: "clear", storeUnavailable: false,
  });

  // Logout deletes the row and clears the cookie.
  const again = await sessionCookie();
  const { POST: logout } = await import("../src/app/api/muel/admin/auth/logout/route");
  const res = await logout(new NextRequest("https://app.invalid/api/muel/admin/auth/logout", {
    method: "POST",
    headers: { cookie: again.cookie, origin: "https://app.invalid" },
  }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") ?? "", /muel_admin_session=;/);
  assert.equal((await resolveSession(req(again.cookie), config)).session, null);
  assert.equal(db.rows("muel_admin_sessions").length, 0);
});

test("logout failure is retryable and keeps the session until confirmed", async t => {
  const db = new FakeDb();
  let revokeStatus = 503;
  installFetch(t, db, (url) => {
    if (url.pathname.endsWith("/oauth2/token/revoke")) {
      return new Response(null, { status: revokeStatus });
    }
    throw new Error(`unexpected discord fetch ${url.pathname}`);
  });
  const { getAdminConfig, resolveSession } = await import("../src/lib/admin/session");
  const config = getAdminConfig()!;
  const req = (cookie: string) =>
    new NextRequest("https://app.invalid/api/admin/me", { headers: { cookie } });
  const { POST: logout } = await import("../src/app/api/muel/admin/auth/logout/route");
  const attempt = (cookie: string) =>
    logout(new NextRequest("https://app.invalid/api/muel/admin/auth/logout", {
      method: "POST",
      headers: { cookie, origin: "https://app.invalid" },
    }));

  // Revoke unconfirmed: 503, cookie not cleared, session row kept.
  const first = await sessionCookie();
  let res = await attempt(first.cookie);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).retryable, true);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /muel_admin_session=;/);
  assert.equal((await resolveSession(req(first.cookie), config)).session?.actorId, USER_ID);

  // Retry once Discord confirms: logout completes and the row is gone.
  revokeStatus = 200;
  res = await attempt(first.cookie);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") ?? "", /muel_admin_session=;/);
  assert.equal((await resolveSession(req(first.cookie), config)).session, null);

  // Session deletion unconfirmed: same retryable contract.
  const second = await sessionCookie();
  db.failSessionDelete = true;
  res = await attempt(second.cookie);
  assert.equal(res.status, 503);
  assert.doesNotMatch(res.headers.get("set-cookie") ?? "", /muel_admin_session=;/);
  assert.equal(db.rows("muel_admin_sessions").length, 1);
  db.failSessionDelete = false;
  res = await attempt(second.cookie);
  assert.equal(res.status, 200);
  assert.equal(db.rows("muel_admin_sessions").length, 0);
});

// ── Guild guard and settings ────────────────────────────────────────────────

test("guild list returns only administered guilds", async t => {
  const db = new FakeDb();
  installFetch(t, db, botDiscord());
  withBotToken(t);
  const { cookie } = await sessionCookie();
  const { GET: listGuilds } = await import("../src/app/api/admin/guilds/route");
  const list = await listGuilds(new NextRequest("https://app.invalid/api/admin/guilds", {
    headers: { cookie },
  }));
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.deepEqual(body.guilds.map((g: { id: string }) => g.id), [ADMIN_GUILD]);
  assert.equal(body.guilds[0].via, "manage_guild");
  assert.equal(body.guilds[0].botPresent, true);
});

test("settings writes are gated, scoped, and channel membership is verified", async t => {
  const db = new FakeDb();
  installFetch(t, db, botDiscord());
  withBotToken(t);
  const { cookie } = await sessionCookie();

  // Cross-origin and non-admin guild are rejected before any write.
  assert.equal((await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false },
    "https://other.invalid")).status, 403);
  assert.equal((await putSetting(cookie, MEMBER_GUILD,
    { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false })).status, 403);
  // Registry validation.
  assert.equal((await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "guild", moduleKey: "nope", settingKey: "enabled", value: true })).status, 400);
  assert.equal((await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "user", moduleKey: "commands", settingKey: "enabled", value: true })).status, 400);
  assert.equal((await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: "yes" })).status, 400);
  assert.equal((await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "user", scopeId: "999999999999999999", moduleKey: "notifications", settingKey: "delivery", value: "dm" })).status, 400);
  // A channel from another guild is rejected before any write.
  const crossGuild = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "channel", scopeId: OTHER_CHANNEL_ID, moduleKey: "channels", settingKey: "type", value: "logs" });
  assert.equal(crossGuild.status, 400);
  assert.equal((await crossGuild.json()).error, "channel_not_in_guild");
  assert.equal(db.settingsWrites.length, 0);

  // Verified channel designation saves.
  const saved = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "channel", scopeId: CHANNEL_ID, moduleKey: "channels", settingKey: "type", value: "logs" });
  assert.equal(saved.status, 200);
  assert.equal(db.settingsWrites.length, 1);
  assert.equal(db.settingsWrites[0].guild_id, ADMIN_GUILD);
  assert.equal(db.settingsWrites[0].scope_id, CHANNEL_ID);
  assert.equal(db.settingsWrites[0].updated_by, USER_ID);

  // Personal layer scope id is derived from the session.
  const personal = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "user", moduleKey: "notifications", settingKey: "delivery", value: "dm" });
  assert.equal(personal.status, 200);
  assert.equal(db.settingsWrites[1].scope_id, USER_ID);

  // Guild detail read works when verified and returns stored settings.
  const detail = await getGuild(cookie, ADMIN_GUILD);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.bot.status, "verified");
  assert.equal(detailBody.channels.length, 1);
  assert.equal(detailBody.settings.length, 2);
});

test("bot installation unconfirmed fails closed for guild read and write in every state", async t => {
  // not_configured: no bot token at all.
  {
    const db = new FakeDb();
    installFetch(t, db, botDiscord());
    const { cookie } = await sessionCookie();
    const detail = await getGuild(cookie, ADMIN_GUILD);
    assert.equal(detail.status, 503);
    assert.equal((await detail.json()).error, "bot_not_configured");
    const put = await putSetting(cookie, ADMIN_GUILD,
      { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false });
    assert.equal(put.status, 503);
    assert.equal(db.settingsWrites.length, 0);
    assert.equal(db.settingsReads, 0);
  }
  // bot_absent and unavailable, with a token configured.
  for (const [guildState, status, error] of [
    ["absent", 403, "bot_absent"],
    ["unavailable", 502, "bot_unavailable"],
  ] as const) {
    const db = new FakeDb();
    installFetch(t, db, botDiscord({ guild: guildState }));
    withBotToken(t);
    const { cookie } = await sessionCookie();
    const detail = await getGuild(cookie, ADMIN_GUILD);
    assert.equal(detail.status, status);
    assert.equal((await detail.json()).error, error);
    const put = await putSetting(cookie, ADMIN_GUILD,
      { scopeType: "channel", scopeId: CHANNEL_ID, moduleKey: "channels", settingKey: "type", value: "logs" });
    assert.equal(put.status, status);
    assert.equal(db.settingsWrites.length, 0);
    assert.equal(db.settingsReads, 0);
    delete process.env.MUEL_DISCORD_BOT_TOKEN;
  }
});

test("unknown channel list fails channel writes closed; guild writes and reads still work", async t => {
  const db = new FakeDb();
  installFetch(t, db, botDiscord({ channels: "unavailable" }));
  withBotToken(t);
  const { cookie } = await sessionCookie();

  // Channel upsert and reset both refuse before touching the store.
  const put = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "channel", scopeId: CHANNEL_ID, moduleKey: "channels", settingKey: "type", value: "logs" });
  assert.equal(put.status, 502);
  assert.equal((await put.json()).error, "channel_list_unavailable");
  const reset = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "channel", scopeId: CHANNEL_ID, moduleKey: "channels", settingKey: "type", value: null });
  assert.equal(reset.status, 502);
  assert.equal(db.settingsWrites.length, 0);
  assert.equal(db.settingsDeletes, 0);

  // Guild-layer writes do not depend on the channel list.
  const guildPut = await putSetting(cookie, ADMIN_GUILD,
    { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false });
  assert.equal(guildPut.status, 200);
  assert.equal(db.settingsWrites.length, 1);

  // Read reports channels as unknown, not empty.
  const detail = await getGuild(cookie, ADMIN_GUILD);
  assert.equal(detail.status, 200);
  const body = await detail.json();
  assert.equal(body.bot.channelsKnown, false);
  assert.deepEqual(body.channels, []);
});

test("bot-confirmed non-member and demoted admin fail closed despite the OAuth snapshot", async t => {
  for (const member of ["non-member", "demoted"] as const) {
    const db = new FakeDb();
    installFetch(t, db, botDiscord({ member }));
    withBotToken(t);
    const { cookie } = await sessionCookie();
    const put = await putSetting(cookie, ADMIN_GUILD,
      { scopeType: "guild", moduleKey: "commands", settingKey: "enabled", value: false });
    assert.equal(put.status, 403);
    assert.equal(db.settingsWrites.length, 0);
    delete process.env.MUEL_DISCORD_BOT_TOKEN;
  }
});
