// Server-only admin dashboard auth: Discord OAuth2 (PKCE S256, public
// client) + encrypted httpOnly session cookie.
//
// Import this only from route handlers. The Discord access/refresh tokens
// never reach browser JavaScript: they live inside an AES-256-GCM sealed
// cookie and are only used server-side against discord.com.
//
// Scope decision: `identify guilds` only.
// - `guilds` returns each guild's owner flag and the user's computed
//   permission bitfield, which is exactly the admin gate a dashboard needs.
// - `guilds.members.read` is deliberately NOT requested: a member object
//   carries role ids but not permissions, so it cannot decide admin status
//   on its own, and it would widen consent for no decision value. When a
//   bot token is configured server-side, member/role re-checks use that
//   instead (see botGuildCheck) with no extra user consent.
// - No email, no guilds.join, no role_connections.write (the last is also
//   incompatible with PKCE).

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const ADMIN_SCOPES = ["identify", "guilds"] as const;
export const SESSION_COOKIE = "muel_admin_session";
export const PENDING_COOKIE = "muel_admin_oauth_pending";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const PENDING_MAX_AGE_SECONDS = 10 * 60;
const DISCORD_API = "https://discord.com/api/v10";

export const PERMISSION_ADMINISTRATOR = BigInt(0x8);
export const PERMISSION_MANAGE_GUILD = BigInt(0x20);
const SNOWFLAKE = /^\d{15,22}$/;

export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && SNOWFLAKE.test(value);
}

export type AdminConfig = {
  clientId: string;
  sessionSecret: string;
  /** Optional. Enables bot-presence, channel list, and member/role re-check. */
  botToken: string | null;
  /** Canonical origin for the OAuth redirect URI, when pinned by env. */
  pinnedOrigin: string | null;
};

/**
 * Read an env var treating blank values as unset. Vercel happily stores
 * empty strings, and `"" ?? fallback` would otherwise shadow a working
 * fallback (or produce a relative redirect URI) instead of failing closed
 * with a setup state.
 */
function envValue(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function configuredClientId(): string | undefined {
  return (
    envValue("NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID") ??
    envValue("NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID")
  );
}

/**
 * Pinned canonical origin: `MUEL_ADMIN_ORIGIN`, falling back to the
 * existing `NEXT_PUBLIC_SITE_URL`. Normalized to a bare http/https origin
 * (any path is dropped) because the OAuth redirect URI is derived from it
 * and must byte-match a Developer Portal entry. Returns "invalid" when a
 * value is set but unusable, so misconfiguration fails closed instead of
 * sending Discord a malformed redirect_uri.
 */
function configuredPinnedOrigin(): string | null | "invalid" {
  const raw = envValue("MUEL_ADMIN_ORIGIN") ?? envValue("NEXT_PUBLIC_SITE_URL");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "invalid";
    return url.origin;
  } catch {
    return "invalid";
  }
}

export function getAdminConfig(): AdminConfig | null {
  const clientId = configuredClientId();
  const sessionSecret = envValue("MUEL_ADMIN_SESSION_SECRET");
  const pinnedOrigin = configuredPinnedOrigin();
  if (!isSnowflake(clientId) || !sessionSecret || sessionSecret.length < 32) return null;
  if (pinnedOrigin === "invalid") return null;
  return {
    clientId,
    sessionSecret,
    botToken: envValue("MUEL_DISCORD_BOT_TOKEN") ?? null,
    pinnedOrigin,
  };
}

/** Env var names still needed before login can work. Names only, never values. */
export function missingAdminEnv(): string[] {
  const missing: string[] = [];
  if (!isSnowflake(configuredClientId())) {
    missing.push("NEXT_PUBLIC_MUEL_DISCORD_CLIENT_ID");
  }
  const secret = envValue("MUEL_ADMIN_SESSION_SECRET");
  if (!secret || secret.length < 32) missing.push("MUEL_ADMIN_SESSION_SECRET (32자 이상)");
  if (configuredPinnedOrigin() === "invalid") {
    missing.push("MUEL_ADMIN_ORIGIN 또는 NEXT_PUBLIC_SITE_URL (https origin 형식)");
  }
  return missing;
}

export function adminOrigin(req: NextRequest, config: AdminConfig): string {
  return config.pinnedOrigin ?? req.nextUrl.origin;
}

export function redirectUri(req: NextRequest, config: AdminConfig): string {
  return `${adminOrigin(req, config)}/api/admin/auth/callback`;
}

// ── PKCE ────────────────────────────────────────────────────────────────────

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

export function createState(): string {
  return randomBytes(32).toString("base64url");
}

export function statesMatch(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── Sealed cookies ──────────────────────────────────────────────────────────

function sealKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function sealValue(secret: string, payload: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(secret), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function unsealValue<T>(secret: string, sealed: string): T | null {
  try {
    const [iv, tag, ciphertext] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    if (!iv || !tag || !ciphertext) return null;
    const decipher = createDecipheriv("aes-256-gcm", sealKey(secret), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8")) as T;
  } catch {
    return null;
  }
}

function cookieOptions(req: NextRequest, maxAge: number, path: string) {
  const pinned = configuredPinnedOrigin();
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    // Secure whenever the request is https, and also when the canonical
    // origin is https (e.g. behind a proxy that presents http to Next):
    // the sealed cookie carries OAuth tokens and must never ride http.
    secure:
      req.nextUrl.protocol === "https:" ||
      (pinned !== null && pinned !== "invalid" && pinned.startsWith("https:")),
    path,
    maxAge,
  };
}

export type PendingOAuth = {
  state: string;
  verifier: string;
  returnTo: string;
  expiresAt: number;
};

export function setPendingCookie(res: NextResponse, req: NextRequest, config: AdminConfig, pending: PendingOAuth) {
  res.cookies.set(PENDING_COOKIE, sealValue(config.sessionSecret, pending), cookieOptions(req, PENDING_MAX_AGE_SECONDS, "/api/admin/auth"));
}

export function readPendingCookie(req: NextRequest, config: AdminConfig): PendingOAuth | null {
  const raw = req.cookies.get(PENDING_COOKIE)?.value;
  if (!raw) return null;
  const pending = unsealValue<PendingOAuth>(config.sessionSecret, raw);
  if (!pending || typeof pending.state !== "string" || typeof pending.verifier !== "string") return null;
  if (pending.expiresAt < Date.now()) return null;
  return pending;
}

export function clearPendingCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(PENDING_COOKIE, "", cookieOptions(req, 0, "/api/admin/auth"));
}

export type AdminUser = {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
};

export type AdminSession = {
  v: 1;
  accessToken: string;
  refreshToken: string | null;
  /** Access-token expiry, epoch ms. */
  expiresAt: number;
  scope: string;
  user: AdminUser;
};

export function setSessionCookie(res: NextResponse, req: NextRequest, config: AdminConfig, session: AdminSession) {
  const remaining = Math.floor((session.expiresAt - Date.now()) / 1000);
  const maxAge = session.refreshToken
    ? SESSION_MAX_AGE_SECONDS
    : Math.max(0, Math.min(SESSION_MAX_AGE_SECONDS, remaining));
  res.cookies.set(SESSION_COOKIE, sealValue(config.sessionSecret, session), cookieOptions(req, maxAge, "/api/admin"));
}

export function clearSessionCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(SESSION_COOKIE, "", cookieOptions(req, 0, "/api/admin"));
}

function readSessionCookie(req: NextRequest, config: AdminConfig): AdminSession | null {
  const raw = req.cookies.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const session = unsealValue<AdminSession>(config.sessionSecret, raw);
  if (
    !session || session.v !== 1 ||
    typeof session.accessToken !== "string" ||
    typeof session.expiresAt !== "number" ||
    !isSnowflake(session.user?.id)
  ) {
    return null;
  }
  return session;
}

// ── Discord OAuth token endpoint (public client: no client_secret) ─────────

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
};

type TokenResult =
  | { ok: true; token: TokenResponse }
  | { ok: false; kind: "invalid" | "transient" };

async function tokenRequest(body: URLSearchParams): Promise<TokenResult> {
  try {
    const res = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) {
      // 400/401 (invalid_grant, invalid_client, …) will never succeed on
      // retry; 429/5xx and network failures may. Callers treat them
      // differently so a Discord outage does not destroy sessions.
      return { ok: false, kind: res.status === 400 || res.status === 401 ? "invalid" : "transient" };
    }
    const data = (await res.json()) as Partial<TokenResponse>;
    if (typeof data.access_token !== "string" || typeof data.expires_in !== "number") {
      return { ok: false, kind: "transient" };
    }
    return { ok: true, token: data as TokenResponse };
  } catch {
    return { ok: false, kind: "transient" };
  }
}

export async function exchangeCode(
  config: AdminConfig,
  code: string,
  verifier: string,
  uri: string,
): Promise<TokenResponse | null> {
  const result = await tokenRequest(new URLSearchParams({
    client_id: config.clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: uri,
    code_verifier: verifier,
  }));
  return result.ok ? result.token : null;
}

function refreshSession(config: AdminConfig, session: AdminSession): Promise<TokenResult> {
  if (!session.refreshToken) return Promise.resolve({ ok: false, kind: "invalid" });
  // Refresh with auth method `none` is accepted only for applications
  // configured as public clients — that portal toggle is a rollout step.
  // If it is off, Discord rejects the grant and the admin signs in again.
  return tokenRequest(new URLSearchParams({
    client_id: config.clientId,
    grant_type: "refresh_token",
    refresh_token: session.refreshToken,
  }));
}

export async function revokeToken(config: AdminConfig, token: string): Promise<void> {
  try {
    await fetch(`${DISCORD_API}/oauth2/token/revoke`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.clientId, token }),
    });
  } catch {
    // Best effort: the sealed cookie is cleared either way.
  }
}

/**
 * Resolve the session, refreshing the access token when it is expired or
 * about to expire. When `refreshed`/`expired` is set the caller must apply
 * the cookie change to its response via applySessionCookie().
 */
export async function resolveSession(
  req: NextRequest,
  config: AdminConfig,
): Promise<{ session: AdminSession | null; cookie: "set" | "clear" | null }> {
  const session = readSessionCookie(req, config);
  if (!session) return { session: null, cookie: null };
  if (session.expiresAt > Date.now() + 60_000) return { session, cookie: null };

  const refreshed = await refreshSession(config, session);
  if (!refreshed.ok) {
    if (refreshed.kind === "transient") {
      // Discord unreachable/5xx: keep the sealed cookie so the next
      // request can retry the refresh. A still-valid access token keeps
      // working; an expired one reports login_required without
      // destroying the session.
      return session.expiresAt > Date.now()
        ? { session, cookie: null }
        : { session: null, cookie: null };
    }
    return { session: null, cookie: "clear" };
  }
  const token = refreshed.token;
  const next: AdminSession = {
    ...session,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? session.refreshToken,
    expiresAt: Date.now() + token.expires_in * 1000,
    scope: token.scope ?? session.scope,
  };
  return { session: next, cookie: "set" };
}

export function applySessionCookie(
  res: NextResponse,
  req: NextRequest,
  config: AdminConfig,
  resolved: { session: AdminSession | null; cookie: "set" | "clear" | null },
) {
  if (resolved.cookie === "set" && resolved.session) setSessionCookie(res, req, config, resolved.session);
  if (resolved.cookie === "clear") clearSessionCookie(res, req);
  return res;
}

// ── Discord API reads ───────────────────────────────────────────────────────

async function discordGet<T>(authorization: string, path: string): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  try {
    const res = await fetch(`${DISCORD_API}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: authorization },
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function fetchCurrentUser(accessToken: string): Promise<AdminUser | null> {
  const res = await discordGet<{ id?: unknown; username?: unknown; global_name?: unknown; avatar?: unknown }>(
    `Bearer ${accessToken}`,
    "/users/@me",
  );
  if (!res.ok || !isSnowflake(res.data.id)) return null;
  return {
    id: res.data.id,
    username: typeof res.data.username === "string" ? res.data.username : "",
    globalName: typeof res.data.global_name === "string" ? res.data.global_name : null,
    avatar: typeof res.data.avatar === "string" ? res.data.avatar : null,
  };
}

export type PartialGuild = {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  /** Permission bitfield as a decimal string (may exceed Number precision). */
  permissions: string;
};

function parseGuilds(data: unknown): PartialGuild[] {
  if (!Array.isArray(data)) return [];
  const guilds: PartialGuild[] = [];
  for (const entry of data as Record<string, unknown>[]) {
    if (!isSnowflake(entry.id) || typeof entry.name !== "string") continue;
    guilds.push({
      id: entry.id,
      name: entry.name,
      icon: typeof entry.icon === "string" ? entry.icon : null,
      owner: entry.owner === true,
      permissions: typeof entry.permissions === "string" ? entry.permissions : "0",
    });
  }
  return guilds;
}

async function fetchAllGuilds(authorization: string): Promise<PartialGuild[] | null> {
  const all: PartialGuild[] = [];
  let after: string | null = null;
  // A user account joins at most ~200 guilds; 5 pages is generous headroom.
  for (let page = 0; page < 5; page++) {
    const query = new URLSearchParams({ limit: "200" });
    if (after) query.set("after", after);
    const res = await discordGet<unknown>(authorization, `/users/@me/guilds?${query}`);
    if (!res.ok) return page === 0 ? null : all;
    if (!Array.isArray(res.data)) return page === 0 ? null : all;
    // Paginate on the raw page, not the parsed batch: entries dropped by
    // parseGuilds must not look like a short final page or shift `after`.
    const raw = res.data as Record<string, unknown>[];
    all.push(...parseGuilds(raw));
    if (raw.length < 200) break;
    const lastId = raw[raw.length - 1]?.id;
    if (!isSnowflake(lastId)) break;
    after = lastId;
  }
  return all;
}

export function fetchUserGuilds(accessToken: string) {
  return fetchAllGuilds(`Bearer ${accessToken}`);
}

/**
 * Bot presence for the guilds actually being listed, checked per guild.
 * Listing every guild the bot has joined (`/users/@me/guilds` as the bot)
 * silently truncates once the bot passes the page cap and would report
 * `botPresent: false` for guilds it is really in. `null` means Discord
 * could not be checked — presence is never guessed.
 */
export async function fetchBotPresence(
  botToken: string,
  guildIds: readonly string[],
): Promise<Map<string, boolean | null>> {
  const presence = new Map<string, boolean | null>();
  const queue = [...guildIds];
  const workers = Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (let guildId = queue.shift(); guildId !== undefined; guildId = queue.shift()) {
      const res = await discordGet<unknown>(`Bot ${botToken}`, `/guilds/${guildId}`);
      presence.set(
        guildId,
        res.ok ? true : res.status === 403 || res.status === 404 ? false : null,
      );
    }
  });
  await Promise.all(workers);
  return presence;
}

/** Admin gate: guild owner, ADMINISTRATOR, or MANAGE_GUILD. */
export function isGuildAdmin(guild: PartialGuild): boolean {
  if (guild.owner) return true;
  let permissions: bigint;
  try {
    permissions = BigInt(guild.permissions);
  } catch {
    return false;
  }
  return (
    (permissions & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR ||
    (permissions & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD
  );
}

export function adminVia(guild: PartialGuild): "owner" | "administrator" | "manage_guild" | null {
  if (guild.owner) return "owner";
  let permissions: bigint;
  try {
    permissions = BigInt(guild.permissions);
  } catch {
    return null;
  }
  if ((permissions & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR) return "administrator";
  if ((permissions & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD) return "manage_guild";
  return null;
}

export type GuildChannel = {
  id: string;
  name: string;
  /** Discord channel type: 0 text, 2 voice, 4 category, 5 announcement, 15 forum. */
  type: number;
  parentId: string | null;
  position: number;
};

export type BotGuildCheck =
  | { status: "not_configured" }
  | { status: "bot_absent" }
  | { status: "unavailable" }
  | {
      status: "verified";
      memberRoleIds: string[];
      /** Recomputed from guild roles; false overrides the OAuth snapshot. */
      computedAdmin: boolean;
      channels: GuildChannel[];
      /**
       * False when the channel list could not be fetched: `channels` is
       * then unknown, not empty, and channel writes must warn as
       * unverified instead of being rejected as not-in-guild.
       */
      channelsKnown: boolean;
    };

/**
 * Optional server-side re-check with the bot token. The OAuth `guilds`
 * permission bitfield stays the primary gate; this adds bot presence, the
 * member's role ids, a permission recomputation from live roles, and the
 * channel list (which no user scope can provide). The bot token must stay
 * server-only — it is never sent to the browser.
 */
export async function botGuildCheck(
  config: AdminConfig,
  guildId: string,
  userId: string,
): Promise<BotGuildCheck> {
  if (!config.botToken) return { status: "not_configured" };
  const auth = `Bot ${config.botToken}`;

  const guild = await discordGet<{ owner_id?: unknown }>(auth, `/guilds/${guildId}`);
  if (!guild.ok) {
    return guild.status === 403 || guild.status === 404
      ? { status: "bot_absent" }
      : { status: "unavailable" };
  }

  const [member, roles, channels] = await Promise.all([
    discordGet<{ roles?: unknown }>(auth, `/guilds/${guildId}/members/${userId}`),
    discordGet<unknown>(auth, `/guilds/${guildId}/roles`),
    discordGet<unknown>(auth, `/guilds/${guildId}/channels`),
  ]);

  const parsedChannels: GuildChannel[] = [];
  const channelsKnown = channels.ok && Array.isArray(channels.data);
  if (channelsKnown) {
    for (const channel of channels.data as Record<string, unknown>[]) {
      if (!isSnowflake(channel.id) || typeof channel.name !== "string" || typeof channel.type !== "number") continue;
      parsedChannels.push({
        id: channel.id,
        name: channel.name,
        type: channel.type,
        parentId: isSnowflake(channel.parent_id) ? channel.parent_id : null,
        position: typeof channel.position === "number" ? channel.position : 0,
      });
    }
    parsedChannels.sort((a, b) => a.position - b.position);
  }

  if (!member.ok && member.status === 404) {
    // The bot is in the guild and Discord says this user is not a member:
    // the OAuth snapshot is stale. Fail closed like a role demotion.
    return {
      status: "verified",
      memberRoleIds: [],
      computedAdmin: false,
      channels: parsedChannels,
      channelsKnown,
    };
  }
  if (!member.ok || !roles.ok) return { status: "unavailable" };

  const memberRoleIds = Array.isArray(member.data.roles)
    ? member.data.roles.filter(isSnowflake)
    : [];
  const rolePermissions = new Map<string, bigint>();
  if (Array.isArray(roles.data)) {
    for (const role of roles.data as Record<string, unknown>[]) {
      if (!isSnowflake(role.id) || typeof role.permissions !== "string") continue;
      try {
        rolePermissions.set(role.id, BigInt(role.permissions));
      } catch {
        // Skip malformed role rows; the OAuth gate still applies.
      }
    }
  }
  // @everyone role id equals the guild id.
  let permissions = rolePermissions.get(guildId) ?? BigInt(0);
  for (const roleId of memberRoleIds) permissions |= rolePermissions.get(roleId) ?? BigInt(0);
  const computedAdmin =
    guild.data.owner_id === userId ||
    (permissions & PERMISSION_ADMINISTRATOR) === PERMISSION_ADMINISTRATOR ||
    (permissions & PERMISSION_MANAGE_GUILD) === PERMISSION_MANAGE_GUILD;

  return {
    status: "verified",
    memberRoleIds,
    computedAdmin,
    channels: parsedChannels,
    channelsKnown,
  };
}

// ── Route helpers ───────────────────────────────────────────────────────────

export function adminJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

/**
 * Cookie-authenticated mutations require a same-origin Origin header.
 * Unlike the Activity bearer routes, a missing Origin is not accepted here.
 */
export function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  if (origin === req.nextUrl.origin) return true;
  const pinned = configuredPinnedOrigin();
  return pinned !== null && pinned !== "invalid" && origin === pinned;
}

/**
 * Post-login landing path. Only `/admin` itself (optionally with a query
 * or fragment) is accepted — `/administrator`, `//host`, and backslash
 * variants all fall back, so this can never become an open redirect.
 */
export function safeReturnTo(value: string | null): string {
  if (!value) return "/admin";
  if (value === "/admin" || value.startsWith("/admin?") || value.startsWith("/admin#")) {
    return value;
  }
  return "/admin";
}

export function guildIconUrl(guild: PartialGuild): string | null {
  return guild.icon
    ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=128`
    : null;
}

export function userAvatarUrl(user: AdminUser): string | null {
  return user.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
    : null;
}
