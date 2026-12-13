import { NextRequest } from "next/server";
import { z } from "zod";
import { getActivityDiscordCredentials } from "@/config/activity-server";
import { forbiddenOrigin, isAllowedOrigin } from "@/lib/request-security";
import { privateJson } from "@/lib/owner-route";

const exchange = z.object({ code: z.string().trim().min(1), activitySlug: z.string().min(1) });

export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req)) return forbiddenOrigin();
  const body = exchange.safeParse(await req.json().catch(() => null));
  if (!body.success) return privateJson({ error: "invalid authorization request" }, 400);
  const { code, activitySlug } = body.data;
  const credentials = getActivityDiscordCredentials(activitySlug);
  if (!credentials) return privateJson({ error: "unknown activity" }, 400);
  if (!credentials.clientId || !credentials.clientSecret) {
    return privateJson({ error: "activity unavailable" }, 503);
  }

  try {
    const response = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId, client_secret: credentials.clientSecret,
        grant_type: "authorization_code", code,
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
