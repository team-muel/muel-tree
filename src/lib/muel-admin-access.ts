import { NextRequest } from "next/server";
import { z } from "zod";
import { isAllowedOrigin } from "./request-security";
import { privateJson } from "./owner-route";

const snowflake = z.string().regex(/^\d{15,22}$/);
const authority = z.object({
  actorId: snowflake, guildId: snowflake,
  member: z.literal(true), muelInstalled: z.literal(true),
  // Discord's server-reported effective permissions, not a client-provided role.
  permissions: z.string().regex(/^\d{1,20}$/),
  verifiedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
}).strict();
const count = z.number().int().nonnegative().safe();
const summary = z.object({
  guildId: snowflake,
  youtube: z.object({ activeSubscriptions: count, delivered24h: count, failed24h: count, uncertain24h: count }).strict(),
  announcements: z.object({ enabled: count, paused: count }).strict(),
  questionOfDay: z.object({ configured: z.boolean(), enabled: z.boolean() }).strict(),
  welcome: z.object({ configured: z.boolean(), enabled: z.boolean() }).strict(),
}).strict();
export type MuelAdminSummary = z.infer<typeof summary>;
const ADMINISTRATOR = BigInt(1) << BigInt(3);
const MANAGE_GUILD = BigInt(1) << BigInt(5);
const MAX_AGE_MS = 30_000;

function verified(value: unknown, actorId: string, guildId: string, now: number) {
  const parsed = authority.safeParse(value);
  if (!parsed.success || !Number.isSafeInteger(now) || now < 0) return false;
  const grant = parsed.data;
  if (grant.actorId !== actorId || grant.guildId !== guildId
      || grant.verifiedAt > now || now - grant.verifiedAt > MAX_AGE_MS
      || grant.expiresAt <= now || grant.expiresAt > grant.verifiedAt + MAX_AGE_MS) return false;
  const bits = BigInt(grant.permissions);
  if (bits > (BigInt(1) << BigInt(64)) - BigInt(1)) return false;
  return (bits & (ADMINISTRATOR | MANAGE_GUILD)) !== BigInt(0);
}

type Dependencies = {
  // All adapters must be server-owned; never accept actor or permission claims
  // from query strings, browser headers, Discord Activity launch parameters,
  // archived membership counters, or self-asserted role labels.
  identify(req: NextRequest): Promise<unknown>;
  authorize(actorId: string, guildId: string): Promise<unknown>;
  readOverview(guildId: string): Promise<unknown>;
};
const denied = () => privateJson({ error: "server management authority required" }, 403);

/**
 * Future server-only read contract. No production adapter is bound.
 * UI does not invoke this before the actual permission handoff is reviewed.
 */
export function createMuelAdminOverview(deps: Dependencies, time = Date.now) {
  return async (req: NextRequest) => {
    if (!isAllowedOrigin(req)) return denied();
    const guild = snowflake.safeParse(req.nextUrl.searchParams.get("guild"));
    if (!guild.success) return privateJson({ error: "invalid server selection" }, 400);
    try {
      const identity = snowflake.safeParse(await deps.identify(req));
      if (!identity.success) return privateJson({ error: "authentication required" }, 401);
      const actorId = identity.data, guildId = guild.data;
      if (!verified(await deps.authorize(actorId, guildId), actorId, guildId, time())) return denied();
      const data = summary.safeParse(await deps.readOverview(guildId));
      if (!data.success || data.data.guildId !== guildId) return privateJson({ error: "overview unavailable" }, 503);
      // Permission or membership may be revoked while the read is running.
      if (!verified(await deps.authorize(actorId, guildId), actorId, guildId, time())) return denied();
      // Return aggregate status only, no actor/guild/channel IDs, source URLs,
      // titles, user messages, DM content, credentials or raw provider bodies.
      const { youtube, announcements, questionOfDay, welcome } = data.data;
      return privateJson({ ok: true, overview: { youtube, announcements, questionOfDay, welcome } });
    } catch {
      return privateJson({ error: "overview unavailable" }, 503);
    }
  };
}

// No grant exchange is wired: even an existing identify-only OAuth bearer
// must not reach Discord, Supabase or any private data through this route.
export function lockedMuelAdminOverview() {
  return privateJson({ error: "management authorization not connected", code: "management_locked" }, 403);
}
