import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SCOPES,
  clearPendingCookie,
  exchangeCode,
  fetchCurrentUser,
  getAdminConfig,
  readPendingCookie,
  redirectUri,
  safeReturnTo,
  setSessionCookie,
  statesMatch,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// OAuth redirect target. Register this exact URL in the Discord Developer
// Portal for every origin that serves the dashboard:
//   <origin>/api/admin/auth/callback
// Failures redirect back to /admin with a generic error code; the
// authorization code and tokens are never echoed to the browser.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  const fail = (code: string) => {
    const url = new URL("/admin", req.nextUrl.origin);
    url.searchParams.set("error", code);
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", "private, no-store");
    if (config) clearPendingCookie(res, req);
    return res;
  };
  if (!config) return fail("not_configured");

  const params = req.nextUrl.searchParams;
  if (params.get("error")) return fail("denied");
  const iss = params.get("iss");
  if (iss !== null && iss !== "https://discord.com") return fail("invalid_issuer");

  const code = params.get("code");
  const state = params.get("state");
  const pending = readPendingCookie(req, config);
  if (!code || !state || !pending || !statesMatch(pending.state, state)) {
    return fail("invalid_state");
  }

  const token = await exchangeCode(config, code, pending.verifier, redirectUri(req, config));
  if (!token) return fail("exchange_failed");

  const granted = new Set((token.scope ?? "").split(" ").filter(Boolean));
  if (!ADMIN_SCOPES.every((scope) => granted.has(scope))) return fail("missing_scope");

  const user = await fetchCurrentUser(token.access_token);
  if (!user) return fail("exchange_failed");

  const res = NextResponse.redirect(new URL(safeReturnTo(pending.returnTo), req.nextUrl.origin));
  res.headers.set("Cache-Control", "private, no-store");
  clearPendingCookie(res, req);
  setSessionCookie(res, req, config, {
    v: 1,
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? null,
    expiresAt: Date.now() + token.expires_in * 1000,
    scope: token.scope,
    user,
  });
  return res;
}
