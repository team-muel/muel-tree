import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SCOPES,
  adminJson,
  createPkcePair,
  createState,
  getAdminConfig,
  missingAdminEnv,
  redirectUri,
  safeReturnTo,
  setPendingCookie,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Starts Discord OAuth2 authorization-code flow with PKCE (S256).
// The code verifier and state stay in a sealed httpOnly cookie; only the
// S256 challenge leaves the server. No client_secret is used anywhere in
// this flow (public-client direction).
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503);
  }

  const { verifier, challenge } = createPkcePair();
  const state = createState();
  const returnTo = safeReturnTo(req.nextUrl.searchParams.get("returnTo"));

  const authorize = new URL("https://discord.com/oauth2/authorize");
  authorize.searchParams.set("client_id", config.clientId);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("redirect_uri", redirectUri(req, config));
  authorize.searchParams.set("scope", ADMIN_SCOPES.join(" "));
  authorize.searchParams.set("state", state);
  authorize.searchParams.set("code_challenge", challenge);
  authorize.searchParams.set("code_challenge_method", "S256");

  const res = NextResponse.redirect(authorize);
  res.headers.set("Cache-Control", "private, no-store");
  setPendingCookie(res, req, config, {
    state,
    verifier,
    returnTo,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });
  return res;
}
