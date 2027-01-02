import { NextRequest, NextResponse } from "next/server";
import { createWindowLimiter } from "@/lib/admin/login-limit";
import { startWebOAuth } from "@/lib/muel-web-admin-contract";
import {
  AdminAuthStoreFull,
  AdminAuthPayloadTooLarge,
  recordRefusal,
  AdminAuthStoreUnavailable,
  createSupabaseAdminAuthStore,
} from "@/lib/admin/auth-store";
import { createOpaqueId } from "@/lib/admin/seal";
import {
  adminJson,
  canStartLogin,
  getAdminConfig,
  missingAdminEnv,
  readPendingHandle,
  redirectUri,
  safeReturnTo,
  setPendingCookie,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Every start takes one of 64 shared places for up to five minutes, so one
// address may not take many. Counted per instance and never stored; the
// database limit is what actually holds.
const allowStart = createWindowLimiter(8, 5 * 60_000);

// Next answers HEAD with GET by default, which would start a login.
export function HEAD() {
  return new NextResponse(null, { status: 405, headers: { Allow: "GET", "Cache-Control": "private, no-store" } });
}

// Starts Discord OAuth2 authorization-code flow with PKCE (S256) via the
// web contract. The state + code verifier are stored server-side as a
// 5-minute pending transaction; the browser cookie holds only an opaque
// handle bound to this browser. No client_secret is used anywhere in
// this flow (public-client direction), and the redirect URI must be the
// contract's https callback path.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!canStartLogin(config)) {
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

  const fail = (code: string) => {
    const url = new URL("/admin", req.nextUrl.origin);
    url.searchParams.set("error", code);
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", "private, no-store");
    return res;
  };
  if (!allowStart(req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown")) {
    recordRefusal("pending", "source_local");
    return fail("login_busy");
  }

  const store = createSupabaseAdminAuthStore(config.sessionSecret);
  const abandoned = readPendingHandle(req);
  if (abandoned) await store.dropTransaction(abandoned);

  const handle = createOpaqueId();
  try {
    await store.createTransaction(handle, {
      ...started.transaction,
      returnTo: safeReturnTo(req.nextUrl.searchParams.get("returnTo")),
    });
  } catch (error) {
    if (error instanceof AdminAuthStoreFull) return fail("login_busy");
    if (error instanceof AdminAuthPayloadTooLarge) return fail("auth_payload_too_large");
    if (error instanceof AdminAuthStoreUnavailable) return fail("auth_store_unavailable");
    throw error;
  }

  const res = NextResponse.redirect(started.authorizeUrl);
  res.headers.set("Cache-Control", "private, no-store");
  setPendingCookie(res, req, handle);
  return res;
}
