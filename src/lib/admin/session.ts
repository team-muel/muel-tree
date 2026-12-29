// Server-only admin dashboard auth: Discord OAuth2 (PKCE S256, public
// client) following the web-only contract in src/lib/muel-web-admin-contract.ts
// (startWebOAuth / finishWebOAuth / authorizeWebGuild).
//
// Import this only from route handlers. The browser holds only opaque ids
// in httpOnly cookies: a pending-transaction handle (5 minutes) during
// login and a session id (absolute expiry min(30 minutes, expires_in))
// afterwards. The PKCE verifier and the Discord access token live in the
// server-owned store (src/lib/admin/auth-store.ts), never in a cookie,
// and no refresh token is stored or used — expiry means signing in again.
//
// Scope decision: `identify guilds` only, and the granted scope must be
// exactly that set. `guilds` returns each guild's owner flag and the
// user's computed permission bitfield, which is exactly the admin gate a
// dashboard needs. `guilds.members.read` is deliberately NOT requested:
// a member object carries role ids but not permissions, so it cannot
// decide admin status on its own, and it would widen consent for no
// decision value. Member/role/channel re-checks use the bot token
// server-side instead (see botGuildCheck), and a guild whose bot
// installation cannot be verified is not readable or writable at all.

import { NextRequest, NextResponse } from "next/server";
import {
  AdminAuthStoreUnavailable,
  AdminUserProfile,
  StoredSession,
  createSupabaseAdminAuthStore,
} from "@/lib/admin/auth-store";
import { isOpaqueId } from "@/lib/admin/seal";

export const ADMIN_SCOPES = ["identify", "guilds"] as const;
export const SESSION_COOKIE = "muel_admin_session";
export const PENDING_COOKIE = "muel_admin_oauth_pending";
/** Absolute session cap; the contract also caps at Discord expires_in. */
export const SESSION_MAX_AGE_SECONDS = 30 * 60;
export const PENDING_MAX_AGE_SECONDS = 5 * 60;
/** Fixed by the web OAuth contract; register this exact path in the portal. */
export const AUTH_CALLBACK_PATH = "/api/muel/admin/auth/callback";
const AUTH_COOKIE_PATH = "/api/muel/admin/auth";
const SESSION_COOKIE_PATH = "/api";
const DISCORD_API = "https://discord.com/api/v10";

export const PERMISSION_ADMINISTRATOR = BigInt(0x8);
export const PERMISSION_MANAGE_GUILD = BigInt(0x20);
const SNOWFLAKE = /^\d{15,22}$/;

export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && SNOWFLAKE.test(value);
}

export type AdminConfig = {
  clientId: string;
  /** Seals auth-store payloads; never sent to the browser. */
  sessionSecret: string;
  /** Bot token for installation/member/role/channel verification. */
  botToken: string | null;
  /** Canonical https origin for the OAuth redirect URI, when pinned by env. */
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
 * existing `NEXT_PUBLIC_SITE_URL`. Normalized to a bare https origin (any
 * path is dropped) because the OAuth redirect URI is derived from it and
 * must byte-match a Developer Portal entry. The web OAuth contract
 * requires https, so an http value is "invalid" and fails closed instead
 * of starting a login Discord would reject. Returns "invalid" when a
 * value is set but unusable.
 */
function configuredPinnedOrigin(): string | null | "invalid" {
  const raw = envValue("MUEL_ADMIN_ORIGIN") ?? envValue("NEXT_PUBLIC_SITE_URL");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "invalid";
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
  return `${adminOrigin(req, config)}${AUTH_CALLBACK_PATH}`;
}

// ── Opaque-id cookies ───────────────────────────────────────────────────────

function cookieOptions(req: NextRequest, maxAge: number, path: string) {
  const pinned = configuredPinnedOrigin();
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    // Secure whenever the request is https, and also when the canonical
    // origin is https (e.g. behind a proxy that presents http to Next).
    secure:
      req.nextUrl.protocol === "https:" ||
      (pinned !== null && pinned !== "invalid" && pinned.startsWith("https:")),
    path,
    maxAge,
  };
}

/** Cookie carries only the browser-bound transaction handle, never the verifier. */
export function setPendingCookie(res: NextResponse, req: NextRequest, handle: string) {
  res.cookies.set(PENDING_COOKIE, handle, cookieOptions(req, PENDING_MAX_AGE_SECONDS, AUTH_COOKIE_PATH));
}

export function readPendingHandle(req: NextRequest): string | null {
  const raw = req.cookies.get(PENDING_COOKIE)?.value;
  return isOpaqueId(raw) ? raw : null;
}

export function clearPendingCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(PENDING_COOKIE, "", cookieOptions(req, 0, AUTH_COOKIE_PATH));
}

export type AdminUser = AdminUserProfile;
export type AdminSession = StoredSession;

/** Cookie carries only the opaque session id; tokens stay in the server store. */
export function setSessionCookie(
  res: NextResponse,
  req: NextRequest,
  sessionId: string,
  expiresAt: number,
) {
  const remaining = Math.floor((expiresAt - Date.now()) / 1000);
  const maxAge = Math.max(0, Math.min(SESSION_MAX_AGE_SECONDS, remaining));
  res.cookies.set(SESSION_COOKIE, sessionId, cookieOptions(req, maxAge, SESSION_COOKIE_PATH));
}

export function clearSessionCookie(res: NextResponse, req: NextRequest) {
  res.cookies.set(SESSION_COOKIE, "", cookieOptions(req, 0, SESSION_COOKIE_PATH));
}

export function readSessionId(req: NextRequest): string | null {
  const raw = req.cookies.get(SESSION_COOKIE)?.value;
  return isOpaqueId(raw) ? raw : null;
}

export type ResolvedSession = {
  session: AdminSession | null;
  /** "clear" when the cookie names no live server session and must be dropped. */
  cookie: "clear" | null;
  /** True when the shared store could not be reached; fail closed, keep the cookie. */
  storeUnavailable: boolean;
};

/**
 * Resolve the opaque session cookie against the server store. There is
 * no refresh path: an expired or invalidated session is gone and the
 * admin signs in again.
 */
export async function resolveSession(
  req: NextRequest,
  config: AdminConfig,
): Promise<ResolvedSession> {
  const raw = req.cookies.get(SESSION_COOKIE)?.value;
  if (!raw) return { session: null, cookie: null, storeUnavailable: false };
  const sessionId = readSessionId(req);
  if (!sessionId) return { session: null, cookie: "clear", storeUnavailable: false };

  const store = createSupabaseAdminAuthStore(config.sessionSecret);
  let session: AdminSession | null;
  try {
    session = await store.getSession(sessionId);
  } catch (error) {
    if (error instanceof AdminAuthStoreUnavailable) {
      return { session: null, cookie: null, storeUnavailable: true };
    }
    throw error;
  }
  if (
    !session ||
    !isSnowflake(session.actorId) ||
    typeof session.accessToken !== "string" ||
    !session.accessToken ||
    typeof session.expiresAt !== "number" ||
    session.user?.id !== session.actorId
  ) {
    return { session: null, cookie: "clear", storeUnavailable: false };
  }
  if (session.expiresAt <= Date.now()) {
    // Absolute expiry reached. Remove the row so it cannot be revived.
    await store.deleteSession(sessionId).catch(() => undefined);
    return { session: null, cookie: "clear", storeUnavailable: false };
  }
  return { session, cookie: null, storeUnavailable: false };
}

export function applySessionCookie(
  res: NextResponse,
  req: NextRequest,
  resolved: ResolvedSession,
) {
  if (resolved.cookie === "clear") clearSessionCookie(res, req);
  return res;
}

// ── Discord OAuth endpoints (public client: no client_secret) ──────────────

/**
 * Raw token-endpoint exchange for finishWebOAuth, which validates the
 * response shape, exact scope set, and expiry cap. The form is built by
 * the contract (client_id, grant_type, code, code_verifier,
 * redirect_uri). Any refresh_token in the response is discarded by the
 * contract and never stored.
 */
export async function exchangeTokenForm(form: URLSearchParams): Promise<unknown> {
  const res = await fetch(`${DISCORD_API}/oauth2/token`, {
    method: "POST",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  if (!res.ok) throw new Error("discord token exchange failed");
  return res.json();
}

export async function fetchCurrentUserRaw(accessToken: string): Promise<unknown> {
  const res = await fetch(`${DISCORD_API}/users/@me`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error("discord identity fetch failed");
  return res.json();
}

export function parseAdminUser(data: unknown): AdminUser | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (!isSnowflake(record.id)) return null;
  return {
    id: record.id,
    username: typeof record.username === "string" ? record.username : "",
    globalName: typeof record.global_name === "string" ? record.global_name : null,
    avatar: typeof record.avatar === "string" ? record.avatar : null,
  };
}

/**
 * Revoke the Discord access token. Returns false when Discord did not
 * confirm the revocation, so logout can fail retryably instead of
 * reporting success while the token may still be live.
 */
export async function revokeToken(config: AdminConfig, token: string): Promise<boolean> {
  try {
    const res = await fetch(`${DISCORD_API}/oauth2/token/revoke`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: config.clientId, token }),
    });
    return res.ok;
  } catch {
    return false;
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

export type PartialGuild = {
  id: string;
  name: string;
  icon: string | null;
  owner: boolean;
  /** Permission bitfield as a decimal string (may exceed Number precision). */
  permissions: string;
};

/**
 * Validate one raw guilds page before any display normalization. The
 * authorization fields (`id`, `owner`, `permissions`) must be present
 * and well-typed in the raw payload: an `owner: true` row with missing
 * or non-string permissions must not be normalized into an admin grant,
 * and a malformed `name` must not hide a duplicate id. Any malformed
 * or duplicate entry makes the whole list unavailable (null), never a
 * silently shortened one.
 */
function parseGuildPage(data: unknown, seen: Set<string>): PartialGuild[] | null {
  if (!Array.isArray(data) || data.length > 200) return null;
  const guilds: PartialGuild[] = [];
  for (const entry of data) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (
      !isSnowflake(record.id) ||
      typeof record.name !== "string" ||
      typeof record.owner !== "boolean" ||
      typeof record.permissions !== "string" ||
      !/^\d{1,20}$(?![\s\S])/.test(record.permissions) ||
      BigInt(record.permissions) > (BigInt(1) << BigInt(64)) - BigInt(1) ||
      (record.icon !== null && record.icon !== undefined && typeof record.icon !== "string")
    ) {
      return null;
    }
    if (seen.has(record.id)) return null;
    seen.add(record.id);
    guilds.push({
      id: record.id,
      name: record.name,
      icon: typeof record.icon === "string" ? record.icon : null,
      owner: record.owner,
      permissions: record.permissions,
    });
  }
  return guilds;
}

async function fetchAllGuilds(authorization: string): Promise<PartialGuild[] | null> {
  const all: PartialGuild[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  // A user account joins at most ~200 guilds; 5 pages is generous headroom.
  // Every page must succeed and validate: a partial list is unavailable,
  // not a shorter list, because authorization is decided from it. A full
  // fifth page means completeness cannot be confirmed within the cap.
  for (let page = 0; page < 5; page++) {
    const query = new URLSearchParams({ limit: "200" });
    if (after) query.set("after", after);
    const res = await discordGet<unknown>(authorization, `/users/@me/guilds?${query}`);
    if (!res.ok) return null;
    const parsed = parseGuildPage(res.data, seen);
    if (!parsed) return null;
    // A later page must contain only IDs strictly after the requested
    // snowflake. Unique-but-backward IDs are still inconsistent evidence.
    const cursor = after === null ? null : BigInt(after);
    if (cursor !== null && parsed.some((guild) => BigInt(guild.id) <= cursor)) return null;
    all.push(...parsed);
    if (parsed.length < 200) return all;
    after = parsed[parsed.length - 1].id;
  }
  return null;
}

export function fetchUserGuilds(accessToken: string) {
  return fetchAllGuilds(`Bearer ${accessToken}`);
}

/**
 * Bot presence for the guilds actually being listed, checked per guild.
 * Listing every guild the bot has joined (`/users/@me/guilds` as the bot)
 * silently truncates once the bot passes the page cap and would report
 * `botPresent: false` for guilds it is really in. `null` means Discord
 * could not be checked — presence is never guessed. This only annotates
 * the selection list; opening a guild requires the verified bot check in
 * the route guard and fails closed otherwise.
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
       * then unknown, not empty. Channel-scoped writes fail closed in
       * that state; they are never saved as unverified.
       */
      channelsKnown: boolean;
    };

/**
 * Server-side verification with the bot token: bot installation in the
 * guild, the member's live role ids, a permission recomputation from
 * live roles, and the channel list (which no user scope can provide).
 * Anything other than "verified" fails closed in the route guard — the
 * OAuth permission snapshot alone never opens a guild. The bot token
 * must stay server-only; it is never sent to the browser.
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
        // Skip malformed role rows; the guard still requires verified bot
        // state and a computed admin result from the remaining roles.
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
