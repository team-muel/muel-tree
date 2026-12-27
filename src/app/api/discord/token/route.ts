import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivity } from "@/config/activities";
import { isAllowedOrigin } from "@/lib/request-security";
import { privateJson } from "@/lib/owner-route";

const exchange = z.strictObject({
  code: z.string().trim().min(1).max(4096),
  activitySlug: z.string().min(1),
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});

export async function POST(req: NextRequest) {
  const origin = req.headers.get("origin");
  if (!origin || !isAllowedOrigin(req)) return privateJson({ error: "forbidden origin" }, 403);
  const body = exchange.safeParse(await req.json().catch(() => null));
  if (!body.success) return privateJson({ error: "invalid authorization request" }, 400);
  const { code, activitySlug, code_verifier } = body.data;
  const activity = getActivity(activitySlug);
  if (!activity) return privateJson({ error: "unknown activity" }, 400);
  if (!activity.discordClientId) {
    return privateJson({ error: "activity unavailable" }, 503);
  }
  // Keep explicit first-party origins for dev/production; a different Discord
  // Activity must not use this Activity's configured OAuth client ID.
  if (origin.endsWith(".discordsays.com") && origin !== `https://${activity.discordClientId}.discordsays.com`) {
    return privateJson({ error: "forbidden origin" }, 403);
  }

  try {
    const response = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        // OAuth2 token endpoint authentication method "none": no client secret.
        client_id: activity.discordClientId,
        grant_type: "authorization_code", code, code_verifier,
      }),
    });
    if (!response.ok) return privateJson({ error: "authorization failed" }, response.status);
    const data = await response.json();
    if (typeof data?.access_token === "string" && data.access_token) {
      return privateJson({ access_token: data.access_token });
    }
  } catch {
    // Never forward Discord's error response or an authorization code to the UI.
  }
  return privateJson({ error: "authorization unavailable" }, 502);
}
