import { createHash } from "node:crypto";
import { z } from "zod";
import { admissionSchema } from "./gemini-batch-admission";

// Server-only contract seam. No production source/grant table currently proves these
// fields. Never populate them from an HTTP body or Discord membership/preferences.
const opaque = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const revision = z.string().regex(/^[0-9a-f]{64}$/);
const epoch = z.number().int().nonnegative();
const subject = z.object({
  admission: admissionSchema,
  ownerId: opaque,
  workerId: opaque,
  admittedAt: epoch,
  expiresAt: epoch,
}).strict();
export type ScopeSubject = z.infer<typeof subject>;

const authority = z.object({
  jobId: opaque,
  tenantKind: z.enum(["server", "user", "operator"]),
  tenantId: opaque,
  ownerId: opaque,
  workerId: opaque,
  sourceId: opaque,
  sourceRevision: revision,
  // Only a separately verified public source with explicit transfer/reuse rights.
  sourceClass: z.literal("public_nonpersonal_document"),
  reuseBasis: z.enum(["public_domain_verified", "explicit_license_verified"]),
  personalData: z.literal(false),
  purpose: z.literal("public_document_evaluation"),
  transfer: z.literal("gemini_batch"),
  grantId: opaque,
  grantRevision: revision,
  validFrom: epoch,
  validUntil: epoch,
  revoked: z.literal(false),
  privacyHoldAllowsPurpose: z.literal(true),
}).strict();
export type ScopeAuthority = z.infer<typeof authority>;
export type ScopePhase = "prepare" | "submit" | "recover" | "fetch" | "apply";
export type ScopeStamp = Readonly<{ digest: string; expiresAt: number }>;
type Lookup = (subject: ScopeSubject) => Promise<unknown>;
type Result = { ok: false; code: "scope_unverified" }
  | { ok: true; stamp: ScopeStamp; intent: "prepare_only" | "submit_once" | "reconcile_only" | "fetch_only" | "apply_only" };
const denied: Result = Object.freeze({ ok: false, code: "scope_unverified" });
const intents = {
  prepare: "prepare_only", submit: "submit_once", recover: "reconcile_only", fetch: "fetch_only", apply: "apply_only",
} as const;

/**
 * Caller is a server-owned worker, not an HTTP client. Lookup must atomically
 * resolve current tenant/owner/worker/grant, source version and transfer rights
 * from authoritative stores, returning metadata only. No cache, prompt, output,
 * or per-user telemetry. A stamp is not authorization: every phase rereads.
 * It does not grant a provider lease or allow retries after ambiguous submission.
 */
export function createBatchScopeGuard(lookup: Lookup, time = Date.now) {
  return async function check(input: unknown, phase: ScopePhase, previous?: ScopeStamp): Promise<Result> {
    try {
      if (!Object.hasOwn(intents, phase)) return denied;
      const parsed = subject.safeParse(input);
      if (!parsed.success) return denied;
      const request = parsed.data, now = time();
      if (!Number.isSafeInteger(now) || request.admittedAt > now || request.expiresAt <= now
        || request.expiresAt <= request.admittedAt || request.expiresAt - request.admittedAt > 86_400_000) return denied;
      if (phase !== "prepare" && (!previous || previous.expiresAt <= now)) return denied;
      const current = authority.safeParse(await lookup(request));
      if (!current.success) return denied;
      const row = current.data, a = request.admission, checkedAt = time();
      if (!Number.isSafeInteger(checkedAt) || checkedAt < now || request.expiresAt <= checkedAt
        || (phase !== "prepare" && (!previous || previous.expiresAt <= checkedAt))) return denied;
      if (row.jobId !== a.jobId || row.tenantKind !== a.tenantKind || row.tenantId !== a.tenantId || row.ownerId !== request.ownerId
        || row.workerId !== request.workerId || row.sourceId !== a.sourceId || row.sourceRevision !== a.sourceRevision
        || row.validFrom > checkedAt || row.validUntil <= checkedAt || row.validUntil <= row.validFrom) return denied;
      const expiresAt = Math.min(request.expiresAt, row.validUntil);
      const digest = createHash("sha256").update(JSON.stringify({ request, row })).digest("hex");
      if (phase !== "prepare" && (previous?.digest !== digest || previous.expiresAt !== expiresAt)) return denied;
      return { ok: true, stamp: { digest, expiresAt }, intent: intents[phase] };
    } catch { return denied; }
  };
}

// No authoritative production adapter exists. This callable cannot authorize
// anything, even if admission is enabled. Future integration requires review.
export const checkProductionBatchScope = createBatchScopeGuard(async () => null);
