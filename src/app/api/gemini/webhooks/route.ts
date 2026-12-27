import { NextRequest } from "next/server";
import { getGeminiApiKey, requireGeminiInternalCaller } from "@/lib/gemini-ops";
import { boundedJson, privateJson } from "@/lib/gemini-batch-admission";
import { getServerSupabase } from "@/lib/server-supabase";
import { z } from "zod";

export const runtime = "nodejs";
const events = ["interaction.requires_action", "interaction.completed", "interaction.failed", "interaction.cancelled", "video.generated"] as const;
const schema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional(),
  uri: z.string().max(512).optional(),
  subscribedEvents: z.array(z.enum(events)).min(1).max(events.length).optional(),
}).strict();

export async function GET(req: NextRequest) {
  const caller = requireGeminiInternalCaller(req);
  if (!caller.ok) return caller.response;
  try {
    const { data, error } = await getServerSupabase().from("gemini_webhook_configs")
      .select("webhook_name,webhook_id,uri,subscribed_events,active,created_at,updated_at")
      .order("created_at", { ascending: false });
    return error ? privateJson({ error: "webhooks unavailable" }, 503)
      : privateJson({ ok: true, stored: data ?? [] });
  } catch { return privateJson({ error: "webhooks unavailable" }, 503); }
}

export async function POST(req: NextRequest) {
  const caller = requireGeminiInternalCaller(req);
  if (!caller.ok) return caller.response;
  let body: unknown;
  try { body = await boundedJson(req, 2048); } catch { return privateJson({ error: "invalid body" }, 400); }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "invalid webhook configuration" }, 400);
  const { name = "MuelGeminiWebhook", subscribedEvents = [...events] } = parsed.data;
  let uri: string;
  try {
    const site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://muel-tree.vercel.app");
    if (site.protocol !== "https:" || site.username || site.password || site.pathname !== "/" || site.search || site.hash) throw new Error();
    uri = new URL("/api/gemini/webhook", site.origin).href;
  } catch { return privateJson({ error: "webhook receiver not configured" }, 503); }
  if (parsed.data.uri !== undefined && parsed.data.uri !== uri) return privateJson({ error: "webhook URI not approved" }, 403);
  // No new webhook registration until an operator explicitly enables the path.
  if (process.env.GEMINI_WEBHOOK_REGISTRATION_ENABLED !== "true") return privateJson({ error: "webhook registration disabled" }, 503);
  try {
    const db = getServerSupabase();
    // Do not blindly recreate an existing name (provider create is not idempotent).
    const prior = await db.from("gemini_webhook_configs").select("webhook_name").eq("webhook_name", name).maybeSingle();
    if (prior.error) return privateJson({ error: "webhook registry unavailable" }, 503);
    if (prior.data) return privateJson({ error: "webhook already exists; reconcile manually" }, 409);
    // Reserve the name before the non-idempotent provider POST. On ambiguous failure,
    // retain the inactive reservation; operator must reconcile before retrying.
    const reservation = await db.from("gemini_webhook_configs").insert({
      webhook_name: name, uri, subscribed_events: [...new Set(subscribedEvents)], active: false,
    });
    if (reservation.error) return privateJson({ error: "registration not reserved; reconcile manually" }, 409);
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/webhooks", {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": getGeminiApiKey() },
      body: JSON.stringify({ name, uri, subscribed_events: [...new Set(subscribedEvents)] }),
      redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel().catch(() => undefined);
      return privateJson({ error: "webhook registration failed; reconcile manually" }, 502);
    }
    let gemini: Record<string, unknown>;
    try {
      const value = await boundedJson(response, 64 * 1024);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      gemini = value as Record<string, unknown>;
    } catch { return privateJson({ error: "registration unverified; reconcile manually" }, 502); }
    const secret = typeof gemini.new_signing_secret === "string" ? gemini.new_signing_secret
      : typeof gemini.signingSecret === "string" ? gemini.signingSecret : null;
    const id = typeof gemini.id === "string" ? gemini.id : typeof gemini.name === "string" ? gemini.name : null;
    if (!secret || !id) return privateJson({ error: "registration unverified; reconcile manually" }, 502);
    // Store required signing secret only, never the duplicate raw provider response.
    const { data: saved, error } = await db.from("gemini_webhook_configs").update({
      webhook_id: id, signing_secret: secret, active: true,
    }).eq("webhook_name", name).eq("active", false).is("webhook_id", null).select("webhook_name").maybeSingle();
    if (error || !saved) return privateJson({ error: "registration unverified; reconcile manually" }, 502);
    return privateJson({ ok: true, webhook: { id, name, uri, subscribedEvents, signingSecretStored: true } });
  } catch { return privateJson({ error: "registration unverified; reconcile manually" }, 503); }
}
