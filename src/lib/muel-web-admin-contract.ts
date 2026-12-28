import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const ID = /^\d{15,22}$(?![\s\S])/;
const STATE = /^[A-Za-z0-9_-]{43}$(?![\s\S])/;
const MAX_SESSION_MS = 30 * 60_000;
const AUTH_TTL_MS = 5 * 60_000;
const SCOPES = ["identify", "guilds"] as const;
export type WebOAuthConfig = { clientId: string; redirectUri: string };
export type WebOAuthTransaction = { state: string; verifier: string; clientId: string; redirectUri: string; expiresAt: number };
export type WebAdminSession = { actorId: string; accessToken: string; expiresAt: number };
type UnknownRecord = Record<string, unknown>;
const record = (value: unknown): UnknownRecord | null => value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
const validId = (value: unknown): value is string => typeof value === "string" && ID.test(value);
const safeTime = (value: number) => Number.isSafeInteger(value) && value >= 0;

function validateConfig(config: WebOAuthConfig) {
  if (!validId(config.clientId)) throw new Error("invalid web OAuth configuration");
  const url = new URL(config.redirectUri);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
    url.pathname !== "/api/muel/admin/auth/callback" || url.href !== config.redirectUri) {
    throw new Error("invalid web callback configuration");
  }
}

/** Server-only. Supply trusted deployment configuration, never request query data. */
export function startWebOAuth(config: WebOAuthConfig, now: number) {
  validateConfig(config);
  if (!safeTime(now)) throw new Error("invalid clock");
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const transaction: WebOAuthTransaction = { state, verifier, clientId: config.clientId, redirectUri: config.redirectUri, expiresAt: now + AUTH_TTL_MS };
  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri,
    response_type: "code", scope: SCOPES.join(" "), state,
    code_challenge: createHash("sha256").update(verifier, "ascii").digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { authorizeUrl: authorize.href, transaction };
}

type CallbackDependencies = {
  /** Must atomically consume server-stored transaction bound to the initiating browser. */
  consume(browserTransaction: string, state: string): Promise<WebOAuthTransaction | null>;
  exchange(form: URLSearchParams): Promise<unknown>;
  identify(accessToken: string): Promise<unknown>;
  /** Store access token only on the server; return an opaque session ID. No refresh token. */
  createSession(session: WebAdminSession): Promise<string>;
};

export async function finishWebOAuth(config: WebOAuthConfig,
  input: { browserTransaction: string; state: string; code: string; issuer: string },
  deps: CallbackDependencies, clock = Date.now,
): Promise<{ sessionId: string; expiresAt: number } | null> {
  try {
    validateConfig(config);
    if (!STATE.test(input.state) || !STATE.test(input.browserTransaction) || input.issuer !== "https://discord.com" ||
      typeof input.code !== "string" || !input.code || input.code.length > 4096 || /\s/.test(input.code)) return null;
    const tx = await deps.consume(input.browserTransaction, input.state);
    const now = clock();
    if (!tx || !safeTime(now) || !STATE.test(tx.state) || !STATE.test(tx.verifier) ||
        !timingSafeEqual(Buffer.from(tx.state), Buffer.from(input.state)) ||
        tx.clientId !== config.clientId || tx.redirectUri !== config.redirectUri ||
        !safeTime(tx.expiresAt) || tx.expiresAt <= now || tx.expiresAt > now + AUTH_TTL_MS) return null;
    const data = record(await deps.exchange(new URLSearchParams({
      client_id: config.clientId, grant_type: "authorization_code", code: input.code,
      code_verifier: tx.verifier, redirect_uri: tx.redirectUri,
    })));
    if (!data || typeof data.access_token !== "string" || data.access_token.length < 1 ||
      data.access_token.length > 4096 || /\s/.test(data.access_token) || typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== "bearer" || typeof data.scope !== "string" ||
      typeof data.expires_in !== "number" || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) return null;
    const scopes = data.scope.trim().split(/\s+/).sort();
    if (scopes.length !== 2 || scopes[0] !== "guilds" || scopes[1] !== "identify") return null;
    const identity = record(await deps.identify(data.access_token));
    const expiresAt = now + Math.min(MAX_SESSION_MS, data.expires_in * 1000);
    const finishedAt = clock();
    if (!identity || !validId(identity.id) || !safeTime(finishedAt) || finishedAt < now || finishedAt >= expiresAt) return null;
    const sessionId = await deps.createSession({ actorId: identity.id, accessToken: data.access_token, expiresAt });
    return STATE.test(sessionId) ? { sessionId, expiresAt } : null;
  } catch {
    // No intermediate credentials, OAuth failures, or provider body returned.
    return null;
  }
}

const ADMIN = BigInt(8);
const MANAGE_GUILD = BigInt(32);
export function canManageWebGuild(value: unknown, target: string): boolean {
  const guild = record(value);
  if (!guild || !validId(target) || guild.id !== target || typeof guild.owner !== "boolean" ||
      typeof guild.permissions !== "string" || !/^\d{1,20}$(?![\s\S])/.test(guild.permissions)) return false;
  const bits = BigInt(guild.permissions);
  return bits <= (BigInt(1) << BigInt(64)) - BigInt(1) && (guild.owner || (bits & (ADMIN | MANAGE_GUILD)) !== BigInt(0));
}

/** Call on every protected read/write. A browser-selected guild ID is never proof. */
export async function authorizeWebGuild(session: WebAdminSession | null, target: string,
  deps: { guilds(token: string): Promise<unknown>; botInstalled(guildId: string): Promise<boolean> },
  clock = Date.now,
): Promise<boolean> {
  const active = () => {
    const now = clock();
    return !!session && validId(session.actorId) && safeTime(now) && safeTime(session.expiresAt) && session.expiresAt > now;
  };
  if (!active() || !validId(target)) return false;
  try {
    const guilds = await deps.guilds(session!.accessToken);
    if (!Array.isArray(guilds)) return false;
    const matches = guilds.filter(g => record(g)?.id === target);
    if (matches.length !== 1 || !canManageWebGuild(matches[0], target)) return false;
    return await deps.botInstalled(target) === true && active();
  } catch { return false; }
}

// Channel preference can narrow a server policy but cannot enable a module the
// server disallows. Neither layer substitutes for authorization/retention/hold.
export function resolveChannelModule(serverEnabled: boolean, channelOverride: "inherit" | "disabled" | "enabled") {
  return serverEnabled === true && (channelOverride === "inherit" || channelOverride === "enabled");
}
