import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { privateJson } from "./owner-route";
import { requireDiscordUser } from "./request-security";
import { getServerSupabase } from "./server-supabase";
import {
  memberLeftAck, memberLeftId, memberLeftRead, memberLeftSave, memberLeftTest,
  type MemberLeftSave, type MemberLeftTest,
} from "./muel-member-left-contract";

const requestId = z.string().uuid();
const writeBody = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("save"), guild_id: memberLeftId, request_id: requestId, payload: memberLeftSave }).strict(),
  z.object({ operation: z.literal("test"), guild_id: memberLeftId, request_id: requestId, payload: memberLeftTest }).strict(),
]);
export type MemberLeftQueueRequest = {
  id: string; actor_id: string; guild_id: string;
} & (
  { operation: "read"; payload: Record<string, never> }
  | { operation: "save"; payload: MemberLeftSave }
  | { operation: "test"; payload: MemberLeftTest }
);
type QueueResult =
  | { state: "done"; result: unknown }
  | { state: "denied" | "failed" | "duplicate" | "rate_limited" | "timeout" | "unavailable" };
type Dependencies = {
  enabled(): boolean;
  allowedOrigin(req: NextRequest): boolean;
  allowedGuild(guildId: string): boolean;
  identify(req: NextRequest): Promise<unknown>;
  submit(request: MemberLeftQueueRequest): Promise<QueueResult>;
};

export const lockedMemberLeftAdmin = () => privateJson({
  error: "member-left management bridge not connected", code: "management_locked",
}, 403);
const denied = () => privateJson({ error: "server management authority required", code: "management_denied" }, 403);
const unavailable = () => privateJson({ error: "member-left management unavailable", code: "management_unavailable" }, 503);
const invalid = () => privateJson({ error: "invalid member-left request", code: "invalid_request" }, 400);

/**
 * All actual Discord permission checks and actions belong to Bot. The actor is
 * verified from a first-party identify bearer; a guild target is NOT proof of
 * membership. Queue results come only from service-owned rows bound to the
 * exact request, actor, guild and operation. Bot independently checks current
 * installation/member/ManageGuild and destination permission, including again
 * after reads / immediately before each side effect.
 */
export function createMemberLeftAdmin(deps: Dependencies) {
  async function handle(req: NextRequest, mode: "read" | "write") {
    if (!deps.enabled()) return lockedMemberLeftAdmin();
    if (!deps.allowedOrigin(req)) return denied();
    try {
      const target = req.nextUrl.searchParams.get("guild");
      if (mode === "read" && !memberLeftId.safeParse(target).success) return invalid();
      if (mode === "read" && !deps.allowedGuild(target!)) return denied();
      const identity = memberLeftId.safeParse(await deps.identify(req));
      if (!identity.success) return privateJson({ error: "verified Discord identity required", code: "authentication_required" }, 401);
      let request: MemberLeftQueueRequest;
      if (mode === "read") {
        request = { id: randomUUID(), actor_id: identity.data, guild_id: target!, operation: "read", payload: {} };
      } else {
        if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return invalid();
        const length = req.headers.get("content-length");
        if (length && (!/^\d+$/.test(length) || Number(length) > 8192)) return invalid();
        const body = await req.text();
        if (body.length > 8192) return invalid();
        let value: unknown;
        try { value = JSON.parse(body); } catch { return invalid(); }
        const parsed = writeBody.safeParse(value);
        if (!parsed.success) return invalid();
        const { guild_id, request_id, operation, payload } = parsed.data;
        if (!deps.allowedGuild(guild_id)) return denied();
        // The browser chooses a target and idempotency key, never an actor.
        request = operation === "save"
          ? { id: request_id, actor_id: identity.data, guild_id, operation, payload: payload as MemberLeftSave }
          : { id: request_id, actor_id: identity.data, guild_id, operation, payload: payload as MemberLeftTest };
      }
      const result = await deps.submit(request);
      if (result.state === "denied") return denied();
      if (result.state === "duplicate") return privateJson({
        error: "request already submitted; read current status before any new action",
        code: "request_duplicate",
      }, 409);
      if (result.state === "rate_limited") return privateJson({
        error: "management queue admission limited; wait before any new action", code: "rate_limited",
      }, 429);
      if (result.state === "timeout") return privateJson({
        error: "result not confirmed; do not automatically retry this action",
        code: "result_unconfirmed",
      }, 504);
      if (result.state !== "done") return unavailable();
      if (request.operation === "read") {
        const panel = memberLeftRead.safeParse(result.result);
        if (!panel.success || panel.data.guild_id !== request.guild_id) return unavailable();
        const data = panel.data;
        if (data.scope === "godak" &&
          (data.channels.some(channel => channel.id !== "1335712050470453331") ||
            (data.config && data.config.channel_id !== "1335712050470453331"))) return unavailable();
        if (new Set(data.channels.map(channel => channel.id)).size !== data.channels.length) return unavailable();
        return privateJson({ ok: true, panel: data });
      }
      // Never return raw Bot result data, channel/user receipts or provider details.
      if (!memberLeftAck.safeParse(result.result).success) return unavailable();
      return privateJson({ ok: true });
    } catch {
      // No payload, Discord token, request id, provider response or SQL details in logs or client errors.
      return unavailable();
    }
  }

  return {
    GET: (req: NextRequest) => handle(req, "read"),
    POST: (req: NextRequest) => handle(req, "write"),
  };
}

/** Only this configured Activity may supply an identify bearer. No OAuth scope changes. */
export async function identifyMemberLeftActivity(req: NextRequest): Promise<unknown> {
  const app = process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID;
  if (!memberLeftId.safeParse(app).success) return null;
  const token = req.headers.get("authorization");
  if (!/^Bearer [^\s]+$/.test(token ?? "")) return null;
  // Identity is independently verified; app binding rejects unrelated OAuth bearers.
  const [identity, response] = await Promise.all([
    requireDiscordUser(req),
    fetch("https://discord.com/api/v10/oauth2/@me", {
      headers: { Authorization: token! }, cache: "no-store", signal: AbortSignal.timeout(8000),
    }),
  ]);
  if (!identity.ok || !response.ok) return null;
  const authorization = z.object({
    application: z.object({ id: memberLeftId }),
    scopes: z.array(z.string()).max(40),
    expires: z.string().datetime({ offset: true }),
    user: z.object({ id: memberLeftId }),
  }).safeParse(await response.json());
  if (!authorization.success) return null;
  const proof = authorization.data;
  if (proof.application.id !== app || proof.user.id !== identity.user.id
      || !proof.scopes.includes("identify") || Date.parse(proof.expires) <= Date.now()) return null;
  return identity.user.id;
}

/** No cookies or ambient authentication. Only exact first-party origins are accepted. */
export function memberLeftOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.method === "GET";
  const app = process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID;
  const allowed = new Set([
    "https://muel-tree.vercel.app",
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : undefined,
    memberLeftId.safeParse(app).success ? `https://${app}.discordsays.com` : undefined,
  ]);
  // No broad *.discordsays.com, localhost, or user-supplied callback.
  return allowed.has(origin);
}

export function memberLeftGuildAllowed(guildId: string): boolean {
  return (process.env.MUEL_MEMBER_LEFT_ADMIN_GUILD_IDS ?? "").split(",")
    .map(value => value.trim()).filter(value => memberLeftId.safeParse(value).success).includes(guildId);
}

const queueRow = z.object({
  id: requestId,
  actor_id: memberLeftId,
  guild_id: memberLeftId,
  operation: z.enum(["read", "save", "test"]),
  state: z.enum(["pending", "claimed", "done", "denied", "failed"]),
  result: z.unknown().nullable(),
  expires_at: z.string().datetime({ offset: true }),
}).strict();
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type QueueInsert = MemberLeftQueueRequest & { state: "pending"; expires_at: string };
type QueueTransport = {
  insert(request: QueueInsert): Promise<"inserted" | "duplicate" | "rate_limited" | "unavailable">;
  read(request: MemberLeftQueueRequest): Promise<{ data: unknown; failed: boolean }>;
  now(): number;
  wait(ms: number): Promise<void>;
};
/** Service-only queue: one insert, no retry on loss/timeout, no direct settings writes. */
export function createMemberLeftQueueSubmit(deps: QueueTransport) {
  return async (request: MemberLeftQueueRequest): Promise<QueueResult> => {
    const deadline = deps.now() + 20_000;
    const inserted = await deps.insert({
      ...request, state: "pending", expires_at: new Date(deadline).toISOString(),
    });
    if (inserted !== "inserted") return { state: inserted };
    while (deps.now() < deadline) {
      const read = await deps.read(request);
      if (read.failed) return { state: "timeout" };
      const parsed = queueRow.safeParse(read.data);
      if (!parsed.success) return { state: "unavailable" };
      const row = parsed.data;
      if (row.id !== request.id || row.actor_id !== request.actor_id || row.guild_id !== request.guild_id
        || row.operation !== request.operation || Date.parse(row.expires_at) !== deadline) return { state: "unavailable" };
      if (deps.now() >= deadline) return { state: "timeout" };
      if (row.state === "done") return { state: "done", result: row.result };
      if (row.state === "denied" || row.state === "failed") return { state: row.state };
      await deps.wait(500);
    }
    return { state: "timeout" };
  };
}

export const submitMemberLeftRequest = createMemberLeftQueueSubmit({
  now: Date.now, wait: pause,
  async insert(request) {
    const db = getServerSupabase();
    const result = await db.from("muel_member_left_admin_requests")
      .insert(request).abortSignal(AbortSignal.timeout(3000));
    if (result.error?.code === "23505") return "duplicate";
    if (result.error?.code === "P0001" && result.error.message === "member_left_rate_limited") return "rate_limited";
    return result.error ? "unavailable" : "inserted";
  },
  async read(request) {
    const db = getServerSupabase();
    const result = await db.from("muel_member_left_admin_requests")
      .select("id,actor_id,guild_id,operation,state,result,expires_at")
      .eq("id", request.id).eq("actor_id", request.actor_id)
      .eq("guild_id", request.guild_id).eq("operation", request.operation)
      .maybeSingle().abortSignal(AbortSignal.timeout(3000));
    return { data: result.data, failed: Boolean(result.error) };
  },
});
