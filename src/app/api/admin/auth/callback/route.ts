import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SCOPES,
  clearPendingCookie,
  createSession,
  exchangeCode,
  fetchCurrentUser,
  fetchUserGuilds,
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

  // The user token is used for these two reads and then dropped. It is not
  // revoked here: Discord revokes the whole authorization with it, which
  // would also end the same user's Activity login.
  const [user, guilds] = await Promise.all([
    fetchCurrentUser(token.access_token),
    fetchUserGuilds(token.access_token),
  ]);
  if (!user || !guilds) return fail("exchange_failed");

  const res = NextResponse.redirect(new URL(safeReturnTo(pending.returnTo), req.nextUrl.origin));
  res.headers.set("Cache-Control", "private, no-store");
  clearPendingCookie(res, req);
  setSessionCookie(res, req, config, createSession(user, guilds, token.expires_in));
  return res;
}
