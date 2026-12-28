// Server-only admin dashboard auth: Discord OAuth2 (PKCE S256, public
// client) + encrypted httpOnly session cookie.
//
// Import this only from route handlers. The Discord user token is used once,
// inside the callback, and then dropped: neither the access nor the refresh
// token is stored anywhere, sealed or not. The session cookie holds only the
// verified user id/profile and the ids of guilds the user administered at
// login. It expires within 30 minutes and the user signs in again.
//
// Scope decision: `identify guilds` only.
// - `guilds` returns each guild's owner flag and the user's computed
//   permission bitfield, which is exactly the admin gate a dashboard needs.
// - `guilds.members.read` is deliberately NOT requested: a member object
//   carries role ids but not permissions, so it cannot decide admin status
//   on its own, and it would widen consent for no decision value.
// - The authority on every request is the bot token: live member roles and
//   guild role permissions (see botGuildCheck). The login-time guild ids can
//   only narrow what is checked; they never grant access.
// - No email, no guilds.join, no role_connections.write (the last is also
//   incompatible with PKCE).

import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

export const ADMIN_SCOPES = ["identify", "guilds"] as const;
export const SESSION_COOKIE = "muel_admin_session";
export const PENDING_COOKIE = "muel_admin_oauth_pending";
export const SESSION_MAX_AGE_SECONDS = 30 * 60;
/** Keeps the sealed cookie under the 4 KB browser limit. */
export const MAX_SESSION_GUILDS = 100;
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
  /** Required: live member/role authority, bot presence, and channel list. */
  botToken: string;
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
  const botToken = envValue("MUEL_DISCORD_BOT_TOKEN");
  if (!isSnowflake(clientId) || !sessionSecret || sessionSecret.length < 32 || !botToken) return null;
  if (pinnedOrigin === "invalid") return null;
  return {
    clientId,
    sessionSecret,
    botToken,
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
  if (!envValue("MUEL_DISCORD_BOT_TOKEN")) missing.push("MUEL_DISCORD_BOT_TOKEN");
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
  v: 2;
  /** Session expiry, epoch ms. Checked server-side, not only by the cookie. */
  expiresAt: number;
  user: AdminUser;
  /** Guilds administered at login. Narrows live checks; never grants access. */
  guildIds: string[];
};

export function createSession(user: AdminUser, guilds: PartialGuild[], tokenLifetimeSeconds: number): AdminSession {
  const lifetime = Math.min(SESSION_MAX_AGE_SECONDS, Math.max(0, tokenLifetimeSeconds));
  return {
    v: 2,
    expiresAt: Date.now() + lifetime * 1000,
    user,
    guildIds: guilds.filter(isGuildAdmin).slice(0, MAX_SESSION_GUILDS).map((guild) => guild.id),
  };
}

export function setSessionCookie(res: NextResponse, req: NextRequest, config: AdminConfig, session: AdminSession) {
  const maxAge = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
  res.cookies.set(SESSION_COOKIE, sealValue(config.sessionSecret, session), cookieOptions(req, maxAge, "/api/admin"));
}

export function clearSessionCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(SESSION_COOKIE, "", cookieOptions(req, 0, "/api/admin"));
}

export function readSession(req: NextRequest, config: AdminConfig): AdminSession | null {
  const raw = req.cookies.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  const session = unsealValue<AdminSession>(config.sessionSecret, raw);
  if (
    !session || session.v !== 2 ||
    typeof session.expiresAt !== "number" ||
    session.expiresAt <= Date.now() ||
    !isSnowflake(session.user?.id) ||
    !Array.isArray(session.guildIds) || !session.guildIds.every(isSnowflake)
  ) {
    return null;
  }
  return session;
}

// ── Discord OAuth token endpoint (public client: no client_secret) ─────────

type TokenResponse = {
  access_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
};

export async function exchangeCode(
  config: AdminConfig,
  code: string,
  verifier: string,
  uri: string,
): Promise<TokenResponse | null> {
  try {
    const res = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        grant_type: "authorization_code",
        code,
        redirect_uri: uri,
        code_verifier: verifier,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<TokenResponse>;
    if (typeof data.access_token !== "string" || typeof data.expires_in !== "number") return null;
    return data as TokenResponse;
  } catch {
    return null;
  }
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
    // An incomplete list is unknown, not "fewer guilds".
    if (!res.ok || !Array.isArray(res.data)) return null;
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

/** Login-time candidate filter: guild owner, ADMINISTRATOR, or MANAGE_GUILD. */
export function isGuildAdmin(guild: PartialGuild): boolean {
  try {
    return basisFor(guild.owner, BigInt(guild.permissions)) !== null;
  } catch {
    return guild.owner;
  }
}

export type AdminBasis = "owner" | "administrator" | "manage_guild";

function basisFor(owner: boolean, permissions: bigint): AdminBasis | null {
  if (owner) return "owner";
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
  | { status: "bot_absent" }
  | { status: "unavailable" }
  | { status: "not_admin" }
  | { status: "admin"; guild: { id: string; name: string; icon: string | null }; via: AdminBasis };

/**
 * The authority for every admin request, using the bot token: is the bot in
 * the guild, is this user a member right now, and do their live roles carry
 * owner / ADMINISTRATOR / MANAGE_GUILD? Anything Discord does not answer is
 * "unavailable" and must be refused, never treated as a yes or as "not an
 * admin". The bot token stays server-only.
 */
export async function botGuildCheck(
  config: AdminConfig,
  guildId: string,
  userId: string,
): Promise<BotGuildCheck> {
  const auth = `Bot ${config.botToken}`;
  const [guild, member] = await Promise.all([
    discordGet<{ name?: unknown; icon?: unknown; owner_id?: unknown; roles?: unknown }>(auth, `/guilds/${guildId}`),
    discordGet<{ roles?: unknown }>(auth, `/guilds/${guildId}/members/${userId}`),
  ]);
  if (!guild.ok) {
    return guild.status === 403 || guild.status === 404 ? { status: "bot_absent" } : { status: "unavailable" };
  }
  if (!member.ok) return member.status === 404 ? { status: "not_admin" } : { status: "unavailable" };
  // GET /guilds/{id} includes the full role list with permission bitfields.
  if (
    typeof guild.data.name !== "string" || !isSnowflake(guild.data.owner_id) ||
    !Array.isArray(guild.data.roles) || !Array.isArray(member.data.roles)
  ) {
    return { status: "unavailable" };
  }

  // @everyone's role id equals the guild id.
  const held = new Set<unknown>([guildId, ...member.data.roles]);
  let permissions = BigInt(0);
  for (const role of guild.data.roles as Record<string, unknown>[]) {
    if (!held.has(role.id) || typeof role.permissions !== "string" || !/^\d{1,20}$/.test(role.permissions)) continue;
    permissions |= BigInt(role.permissions);
  }
  const via = basisFor(guild.data.owner_id === userId, permissions);
  if (!via) return { status: "not_admin" };
  return {
    status: "admin",
    guild: { id: guildId, name: guild.data.name, icon: typeof guild.data.icon === "string" ? guild.data.icon : null },
    via,
  };
}

/** Null means the list could not be fetched: unknown, not empty. */
export async function fetchGuildChannels(config: AdminConfig, guildId: string): Promise<GuildChannel[] | null> {
  const res = await discordGet<unknown>(`Bot ${config.botToken}`, `/guilds/${guildId}/channels`);
  if (!res.ok || !Array.isArray(res.data)) return null;
  const channels: GuildChannel[] = [];
  for (const channel of res.data as Record<string, unknown>[]) {
    if (!isSnowflake(channel.id) || typeof channel.name !== "string" || typeof channel.type !== "number") continue;
    channels.push({
      id: channel.id,
      name: channel.name,
      type: channel.type,
      parentId: isSnowflake(channel.parent_id) ? channel.parent_id : null,
      position: typeof channel.position === "number" ? channel.position : 0,
    });
  }
  return channels.sort((a, b) => a.position - b.position);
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

export function guildIconUrl(guild: { id: string; icon: string | null }): string | null {
  return guild.icon
    ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=128`
    : null;
}

export function userAvatarUrl(user: AdminUser): string | null {
  return user.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=128`
    : null;
}
