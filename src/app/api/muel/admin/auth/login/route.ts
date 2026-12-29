import { NextRequest, NextResponse } from "next/server";
import { startWebOAuth } from "@/lib/muel-web-admin-contract";
import {
  AdminAuthStoreUnavailable,
  createSupabaseAdminAuthStore,
} from "@/lib/admin/auth-store";
import { createOpaqueId } from "@/lib/admin/seal";
import {
  adminJson,
  getAdminConfig,
  missingAdminEnv,
  redirectUri,
  safeReturnTo,
  setPendingCookie,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Starts Discord OAuth2 authorization-code flow with PKCE (S256) via the
// web contract. The state + code verifier are stored server-side as a
// 5-minute pending transaction; the browser cookie holds only an opaque
// handle bound to this browser. No client_secret is used anywhere in
// this flow (public-client direction), and the redirect URI must be the
// contract's https callback path.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503);
  }

  let started: ReturnType<typeof startWebOAuth>;
  try {
    started = startWebOAuth(
      { clientId: config.clientId, redirectUri: redirectUri(req, config) },
      Date.now(),
    );
  } catch {
    // Non-https origin (e.g. plain-http local dev) or malformed pinned
    // origin: the contract refuses, and so do we — no login is started.
    return adminJson(
      { error: "admin_not_configured", missing: ["MUEL_ADMIN_ORIGIN (https origin 형식)"] },
      503,
    );
  }

  const handle = createOpaqueId();
  try {
    await createSupabaseAdminAuthStore(config.sessionSecret).createTransaction(handle, {
      ...started.transaction,
      returnTo: safeReturnTo(req.nextUrl.searchParams.get("returnTo")),
    });
  } catch (error) {
    if (error instanceof AdminAuthStoreUnavailable) {
      return adminJson({ error: "auth_store_unavailable" }, 503);
    }
    throw error;
  }

  const res = NextResponse.redirect(started.authorizeUrl);
  res.headers.set("Cache-Control", "private, no-store");
  setPendingCookie(res, req, handle);
  return res;
}
