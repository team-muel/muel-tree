import { NextRequest } from "next/server";
import { createSupabaseAdminAuthStore } from "@/lib/admin/auth-store";
import {
  adminJson,
  clearSessionCookie,
  getAdminConfig,
  isSameOrigin,
  readSessionId,
  resolveSession,
  revokeToken,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Logout invalidates the server session row (so the opaque cookie id is
// useless afterwards, even if copied), best-effort revokes the Discord
// access token, and clears the cookie. There is no refresh token to
// revoke; none was ever stored.
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const config = getAdminConfig();
  const res = adminJson({ ok: true });
  if (config) {
    const sessionId = readSessionId(req);
    const { session } = await resolveSession(req, config);
    if (session) {
      await revokeToken(config, session.accessToken);
    }
    if (sessionId) {
      await createSupabaseAdminAuthStore(config.sessionSecret)
        .deleteSession(sessionId)
        .catch(() => undefined);
    }
    clearSessionCookie(res, req);
  }
  return res;
}
