import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { Webhook } from "standardwebhooks";
import { forbiddenOrigin, isAllowedOrigin, requireDiscordUser } from "@/lib/request-security";
import { getServerSupabase } from "@/lib/server-supabase";

export type GeminiOperationKind = "video" | "batch" | "interaction";

export type GeminiOperationInput = {
  kind: GeminiOperationKind;
  operationName: string;
  model: string;
  prompt?: string | null;
  request: Record<string, unknown>;
  discordUser?: {
    id: string;
    username: string | null;
    avatar: string | null;
  } | null;
};

function hasInternalToken(req: NextRequest, variable: "GEMINI_INTERNAL_API_TOKEN" | "GEMINI_BATCH_INTERNAL_API_TOKEN"): boolean {
  const configured = process.env[variable]?.trim();
  const supplied = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const a = Buffer.from(configured ?? ""), b = Buffer.from(supplied ?? "");
  return Boolean(configured && supplied && a.length === b.length && crypto.timingSafeEqual(a, b));
}

export function requireGeminiInternalCaller(req: NextRequest, variable: "GEMINI_INTERNAL_API_TOKEN" | "GEMINI_BATCH_INTERNAL_API_TOKEN" = "GEMINI_INTERNAL_API_TOKEN") {
  // A server token is not a browser session; no Discord-auth fallback.
  if (variable === "GEMINI_BATCH_INTERNAL_API_TOKEN" && process.env.GEMINI_BATCH_INTERNAL_API_TOKEN?.trim()
      && process.env.GEMINI_BATCH_INTERNAL_API_TOKEN?.trim() === process.env.GEMINI_INTERNAL_API_TOKEN?.trim()) {
    return { ok: false as const, response: NextResponse.json({ error: "internal caller required" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }) };
  }
  if (req.headers.has("origin") || req.headers.has("sec-fetch-site") || !hasInternalToken(req, variable)) {
    return { ok: false as const, response: NextResponse.json({ error: "internal caller required" },
      { status: 403, headers: { "Cache-Control": "private, no-store" } }) };
  }
  return { ok: true as const };
}

export async function requireGeminiCaller(req: NextRequest) {
  if (!isAllowedOrigin(req)) return { ok: false as const, response: forbiddenOrigin() };
  if (hasInternalToken(req, "GEMINI_INTERNAL_API_TOKEN") && !req.headers.has("origin") && !req.headers.has("sec-fetch-site")) {
    return { ok: true as const, discordUser: null };
  }
  const discordAuth = await requireDiscordUser(req);
  if (discordAuth.ok) {
    return { ok: true as const, discordUser: discordAuth.user };
  }

  return {
    ok: false as const,
    response: NextResponse.json({ error: "gemini caller auth required" }, { status: 401 }),
  };
}

export async function insertGeminiOperation(input: GeminiOperationInput) {
  const supabase = getServerSupabase();
  const { data, error } = await supabase
    .from("gemini_operations")
    .upsert(
      {
        operation_name: input.operationName,
        operation_type: input.kind,
        status: "submitted",
        model: input.model,
        prompt: input.prompt ?? null,
        request: input.request,
        created_by_discord_user_id: input.discordUser?.id ?? null,
        created_by_discord_username: input.discordUser?.username ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "operation_name" },
    )
    .select("*")
    .single();

  if (error) {
    throw error;
  }

  return data;
}

export function getGeminiApiKey() {
  const key = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!key) {
    throw new Error("GEMINI_API_KEY is not configured");
  }
  return key;
}

export function extractGeminiOperationName(payload: Record<string, unknown>): string | null {
  // Official thin envelope uses data.id. Envelope id is not the job identity.
  const data = payload.data;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const nested = data as Record<string, unknown>;
    const nestedName = nested.id ?? nested.operationName ?? nested.operation_name ?? nested.name;
    if (typeof nestedName === "string" && nestedName) return nestedName;
  }
  const direct = payload.operationName ?? payload.operation_name ?? payload.name;
  return typeof direct === "string" && direct ? direct : null;
}

export function verifyStandardWebhook(input: {
  body: string;
  headers: Record<string, string>;
  secret: string;
}) {
  try {
    new Webhook(input.secret).verify(input.body, input.headers);
    return true;
  } catch {
    return false;
  }
}

export async function loadGeminiWebhookSecrets() {
  const configured = process.env.GEMINI_WEBHOOK_SECRET?.trim();
  const secrets = configured ? [configured] : [];

  try {
    const { data } = await getServerSupabase()
      .from("gemini_webhook_configs")
      .select("signing_secret")
      .eq("active", true)
      .not("signing_secret", "is", null);
    for (const row of data ?? []) {
      const secret = typeof row.signing_secret === "string" ? row.signing_secret.trim() : "";
      if (secret) secrets.push(secret);
    }
  } catch {
    // If the config table is unavailable, fall back to environment-only verification.
  }

  return Array.from(new Set(secrets));
}
