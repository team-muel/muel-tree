import { NextRequest } from "next/server";
import { createSupabaseAdminAuthStore } from "@/lib/admin/auth-store";
import {
  SESSION_COOKIE,
  adminJson,
  clearSessionCookie,
  getAdminConfig,
  isSameOrigin,
  readSessionId,
  resolveSession,
  revokeToken,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Logout revokes the Discord access token, deletes the server session
// row (so the opaque cookie id is useless afterwards, even if copied),
// and only then clears the cookie. There is no refresh token to revoke;
// none was ever stored.
//
// Both steps must be confirmed. If revocation or deletion fails, the
// response is a retryable 503 and the cookie is kept, so the same
// logout can be retried against the still-present session row instead
// of reporting success while a copied cookie remains valid. Revoke
// runs first because the access token needed to retry it lives in the
// session row; deleting first would strand an unrevoked token.
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);

  const incomplete = () =>
    adminJson({ error: "logout_incomplete", retryable: true }, 503);

  const sessionId = readSessionId(req);
  if (!sessionId) {
    // No cookie, or a value that is not an issued opaque id: there is
    // no server session this request can name. Clear and finish.
    const res = adminJson({ ok: true });
    if (req.cookies.get(SESSION_COOKIE)?.value) clearSessionCookie(res, req);
    return res;
  }

  const config = getAdminConfig();
  if (!config) return incomplete();

  const resolved = await resolveSession(req, config);
  if (resolved.storeUnavailable) return incomplete();
  if (resolved.session && !(await revokeToken(config, resolved.session.accessToken))) {
    return incomplete();
  }
  try {
    // Confirmed even when resolveSession found no live session (expired
    // or malformed row): the row named by this cookie must be gone.
    await createSupabaseAdminAuthStore(config.sessionSecret).deleteSession(sessionId);
  } catch {
    return incomplete();
  }

  const res = adminJson({ ok: true });
  clearSessionCookie(res, req);
  return res;
}
