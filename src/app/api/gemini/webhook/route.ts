import { NextRequest } from "next/server";
import { extractGeminiOperationName, loadGeminiWebhookSecrets, verifyStandardWebhook } from "@/lib/gemini-ops";
import { privateJson } from "@/lib/gemini-batch-admission";
import { getServerSupabase } from "@/lib/server-supabase";

export const runtime = "nodejs";
const known = {
  "video.generated": { kind: "video", status: "completed" },
  "interaction.completed": { kind: "interaction", status: "completed" },
  "interaction.failed": { kind: "interaction", status: "failed" },
  "interaction.cancelled": { kind: "interaction", status: "cancelled" },
  "interaction.requires_action": { kind: "interaction", status: "notified" },
} as const;

async function readBody(req: NextRequest): Promise<string> {
  const max = 64 * 1024;
  if (Number(req.headers.get("content-length") ?? 0) > max || !req.body) throw new Error();
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, body = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > max) throw new Error();
      body += decoder.decode(chunk.value, { stream: true });
    }
    return body + decoder.decode();
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export async function POST(req: NextRequest) {
  let rawBody: string;
  try { rawBody = await readBody(req); } catch { return privateJson({ error: "invalid webhook body" }, 400); }
  try {
    const webhookId = req.headers.get("webhook-id");
    const headers = Object.fromEntries(req.headers.entries());
    const secrets = await loadGeminiWebhookSecrets();
    if (!secrets.length) return privateJson({ error: "webhook verification unavailable" }, 503);
    if (!secrets.some(secret => verifyStandardWebhook({ body: rawBody, headers, secret }))) {
      return privateJson({ error: "invalid webhook signature" }, 401);
    }
    if (!webhookId || !/^[A-Za-z0-9_-]{1,200}$/.test(webhookId)) return privateJson({ error: "invalid webhook id" }, 400);
    let payload: Record<string, unknown>;
    try {
      const value = JSON.parse(rawBody);
      if (!value || Array.isArray(value) || typeof value !== "object") throw new Error();
      payload = value;
    } catch { return privateJson({ error: "invalid webhook body" }, 400); }
    const type = payload.type ?? payload.event_type;
    if (typeof type !== "string" || !Object.hasOwn(known, type)) return privateJson({ ok: true, ignored: true }, 202);
    const spec = known[type as keyof typeof known];
    const resourceId = extractGeminiOperationName(payload);
    // Interactions thin webhook data.id is the opaque id, not the REST path.
    const name = spec.kind === "interaction" && resourceId && /^[A-Za-z0-9_-]{1,200}$/.test(resourceId)
      ? "interactions/" + resourceId : resourceId;
    if (!name || !/^(?:operations\/[A-Za-z0-9_-]{1,200}|models\/[A-Za-z0-9_-]{1,100}\/operations\/[A-Za-z0-9_-]{1,200}|interactions\/[A-Za-z0-9_-]{1,200})$/.test(name)) {
      return privateJson({ ok: true, ignored: true }, 202);
    }
    if (name.startsWith("interactions/") !== (spec.kind === "interaction")) return privateJson({ ok: true, ignored: true }, 202);
    const db = getServerSupabase();
    const lookup = await db.from("gemini_operations").select("id,operation_type,status")
      .eq("operation_name", name).eq("operation_type", spec.kind).maybeSingle();
    if (lookup.error) return privateJson({ error: "webhook unavailable" }, 503);
    if (!lookup.data) return privateJson({ ok: true, ignored: true }, 202);
    // No raw body, headers, source text, error details or generated output retained.
    const receipt = await db.from("gemini_webhook_events").upsert({
      webhook_id: webhookId, event_type: type, operation_name: name, payload: {}, headers: { verified: true },
    }, { onConflict: "webhook_id", ignoreDuplicates: true });
    if (receipt.error) return privateJson({ error: "webhook unavailable" }, 503);
    // Replay after a failed state update is safe; conflicting event ID cannot change another job.
    const recorded = await db.from("gemini_webhook_events").select("event_type,operation_name")
      .eq("webhook_id", webhookId).maybeSingle();
    if (recorded.error || !recorded.data) return privateJson({ error: "webhook unavailable" }, 503);
    if (recorded.data.event_type !== type || recorded.data.operation_name !== name) return privateJson({ error: "webhook conflict" }, 409);
    const terminal = spec.status === "completed" || spec.status === "failed" || spec.status === "cancelled";
    const change = await db.from("gemini_operations").update({
      status: spec.status, completed_at: terminal ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
    }).eq("id", lookup.data.id).eq("operation_type", spec.kind).in("status", ["submitted", "running", "notified"]);
    if (change.error) return privateJson({ error: "webhook unavailable" }, 503);
    return privateJson({ ok: true });
  } catch { return privateJson({ error: "webhook unavailable" }, 503); }
}
