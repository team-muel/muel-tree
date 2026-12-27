import { NextRequest } from "next/server";
import { getGeminiApiKey, requireGeminiCaller } from "@/lib/gemini-ops";
import { privateJson, boundedJson } from "@/lib/gemini-batch-admission";
import { getServerSupabase } from "@/lib/server-supabase";

export const runtime = "nodejs";
const columns = "id,operation_name,operation_type,status,model,created_at,updated_at,completed_at";
const pending = ["submitted", "running", "notified"];
const validName = /^(?:operations\/[A-Za-z0-9_-]{1,200}|models\/[A-Za-z0-9_-]{1,100}\/operations\/[A-Za-z0-9_-]{1,200}|batches\/[A-Za-z0-9_-]{1,200}|interactions\/[A-Za-z0-9_-]{1,200})$/;

export async function GET(req: NextRequest) {
  try {
    const caller = await requireGeminiCaller(req);
    if (!caller.ok) return caller.response;
    const name = req.nextUrl.searchParams.get("name");
    if (!name) {
      if (caller.discordUser) return privateJson({ error: "forbidden" }, 403);
      const { data, error } = await getServerSupabase().from("gemini_operations")
        .select(columns).order("created_at", { ascending: false }).limit(20);
      return error ? privateJson({ error: "operation unavailable" }, 503)
        : privateJson({ ok: true, operations: data ?? [] });
    }
    if (!validName.test(name)) return privateJson({ error: "invalid operation name" }, 400);
    const db = getServerSupabase();
    function scopedQuery() {
      // A signed-in user can only see their own rows. Null owner is internal-only.
      let query = db.from("gemini_operations").select(columns).eq("operation_name", name!);
      if (caller.ok && caller.discordUser) query = query.eq("created_by_discord_user_id", caller.discordUser.id);
      return query.maybeSingle();
    }
    const found = await scopedQuery();
    if (found.error) return privateJson({ error: "operation unavailable" }, 503);
    const row = found.data;
    if (!row) return privateJson({ error: "operation not found" }, 404);
    // No consent/source revision exists for legacy batches. Never download their result.
    if (row.operation_type === "batch" || name.startsWith("batches/")) {
      return privateJson({ error: "batch scope not verified" }, 403);
    }
    if (row.operation_type !== "video" && row.operation_type !== "interaction") {
      return privateJson({ error: "operation unavailable" }, 403);
    }
    if (name.startsWith("interactions/") !== (row.operation_type === "interaction")) return privateJson({ error: "operation unavailable" }, 403);
    if (!pending.includes(row.status)) return privateJson({ ok: true, operationName: name, status: row.status });
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/${name}`, {
      headers: { "x-goog-api-key": getGeminiApiKey() },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel().catch(() => undefined);
      return privateJson({ error: "provider unavailable" }, 502);
    }
    let data: Record<string, unknown>;
    try {
      const value = await boundedJson(response, 256 * 1024);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      data = value as Record<string, unknown>;
    } catch { return privateJson({ error: "provider response unavailable" }, 502); }
    // Legacy long-running operations expose done; Interactions expose status.
    // Only known terminal statuses are applied; no raw results are returned.
    let status: "running" | "notified" | "cancelled" | "failed" | "completed";
    if (row.operation_type === "interaction") {
      if (data.id !== name.slice("interactions/".length)) return privateJson({ error: "provider response unavailable" }, 502);
      switch (data.status) {
        case "in_progress": status = "running"; break;
        case "requires_action": case "requires_continuation": status = "notified"; break;
        case "completed": status = "completed"; break;
        case "failed": case "incomplete": status = "failed"; break;
        case "cancelled": status = "cancelled"; break;
        default: return privateJson({ error: "provider status unavailable" }, 502);
      }
    } else {
      if (typeof data.name === "string" && data.name !== name) return privateJson({ error: "provider response unavailable" }, 502);
      status = data.done === true ? (data.error ? "failed" : "completed") : "running";
    }
    const done = status === "completed" || status === "failed" || status === "cancelled";
    // Re-read ownership after the network call; never persist or return provider body.
    const current = await scopedQuery();
    if (current.error) return privateJson({ error: "operation unavailable" }, 503);
    if (!current.data || current.data.id !== row.id || current.data.operation_type !== row.operation_type) {
      return privateJson({ error: "operation not found" }, 404);
    }
    if (!pending.includes(current.data.status)) return privateJson({ ok: true, operationName: name, status: current.data.status });
    let update = db.from("gemini_operations").update({
      status, completed_at: done ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
    }).eq("id", row.id).eq("operation_type", row.operation_type).in("status", pending);
    if (caller.discordUser) update = update.eq("created_by_discord_user_id", caller.discordUser.id);
    const written = await update.select("status").maybeSingle();
    if (written.error) return privateJson({ error: "operation unavailable" }, 503);
    if (!written.data) return privateJson({ error: "operation changed; retry status" }, 409);
    return privateJson({ ok: true, operationName: name, status: written.data.status });
  } catch {
    return privateJson({ error: "operation unavailable" }, 503);
  }
}
