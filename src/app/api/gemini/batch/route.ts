import { NextRequest } from "next/server";
import { requireGeminiInternalCaller } from "@/lib/gemini-ops";
import { admissionSchema, boundedJson, privateJson } from "@/lib/gemini-batch-admission";
import { getServerSupabase } from "@/lib/server-supabase";

export const runtime = "nodejs";

// Legacy arbitrary prompts are intentionally no longer accepted. This route can
// only record a metadata-only scope review request. No provider call exists here.
export async function POST(req: NextRequest) {
  const caller = requireGeminiInternalCaller(req, "GEMINI_BATCH_INTERNAL_API_TOKEN");
  if (!caller.ok) return caller.response;
  if (process.env.GEMINI_BATCH_ADMISSION_ENABLED !== "true") {
    return privateJson({ error: "batch admission disabled" }, 503);
  }
  let body: unknown;
  try { body = await boundedJson(req, 2048); }
  catch { return privateJson({ error: "invalid admission body" }, 400); }
  const parsed = admissionSchema.safeParse(body);
  if (!parsed.success) return privateJson({ error: "invalid admission metadata" }, 400);
  const input = parsed.data;
  const identity = {
    job_id: input.jobId, tenant_kind: input.tenantKind, tenant_id: input.tenantId,
    source_id: input.sourceId, source_revision: input.sourceRevision,
  };
  try {
    const db = getServerSupabase();
    // A duplicate cannot overwrite scope/owner or extend the original lifetime.
    const inserted = await db.from("gemini_batch_admissions")
      .upsert(identity, { onConflict: "job_id", ignoreDuplicates: true });
    if (inserted.error) return privateJson({ error: "admission unavailable" }, 503);
    const { data, error } = await db.from("gemini_batch_admissions")
      .select("job_id,tenant_kind,tenant_id,source_id,source_revision,state,expires_at")
      .eq("job_id", input.jobId).maybeSingle();
    if (error || !data) return privateJson({ error: "admission unavailable" }, 503);
    if (data.tenant_kind !== input.tenantKind || data.tenant_id !== input.tenantId
      || data.source_id !== input.sourceId || data.source_revision !== input.sourceRevision) {
      return privateJson({ error: "admission conflict" }, 409);
    }
    if (data.state !== "blocked_scope" || Date.parse(data.expires_at) <= Date.now()
      || !Number.isFinite(Date.parse(data.expires_at))) return privateJson({ error: "admission unavailable" }, 409);
    return privateJson({ ok: true, jobId: input.jobId, state: "blocked_scope" }, 202);
  } catch {
    return privateJson({ error: "admission unavailable" }, 503);
  }
}
