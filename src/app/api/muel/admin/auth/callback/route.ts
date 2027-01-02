import { NextRequest, NextResponse } from "next/server";
import { finishWebOAuth } from "@/lib/muel-web-admin-contract";
import {
  AdminAuthStoreUnavailable,
  AdminUserProfile,
  createSupabaseAdminAuthStore,
} from "@/lib/admin/auth-store";
import { createOpaqueId } from "@/lib/admin/seal";
import {
  clearPendingCookie,
  exchangeTokenForm,
  fetchCurrentUserRaw,
  getAdminConfig,
  parseAdminUser,
  readPendingHandle,
  redirectUri,
  safeReturnTo,
  setSessionCookie,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// OAuth redirect target. Register this exact URL in the Discord Developer
// Portal for every https origin that serves the dashboard:
//   <origin>/api/muel/admin/auth/callback
// The web contract enforces, before any session exists: issuer exactly
// https://discord.com (missing iss is rejected), atomic single-use
// consumption of the server-stored pending transaction, exact
// identify+guilds scope, and an absolute session expiry of
// min(30 minutes, expires_in) with no refresh token stored. Failures
// redirect back to /admin with a generic error code; the authorization
// code and tokens are never echoed to the browser, and the session
// cookie carries only an opaque session id.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  const fail = (code: string) => {
    const url = new URL("/admin", req.nextUrl.origin);
    url.searchParams.set("error", code);
    const res = NextResponse.redirect(url);
    res.headers.set("Cache-Control", "private, no-store");
    clearPendingCookie(res, req);
    return res;
  };
  if (!config) return fail("not_configured");

  const params = req.nextUrl.searchParams;
  if (params.get("error")) return fail("denied");

  const store = createSupabaseAdminAuthStore(config.sessionSecret);
  const state: { returnTo: string; profile: AdminUserProfile | null; storeUnavailable: boolean } = {
    returnTo: "/admin",
    profile: null,
    storeUnavailable: false,
  };

  const finished = await finishWebOAuth(
    { clientId: config.clientId, redirectUri: redirectUri(req, config) },
    {
      browserTransaction: readPendingHandle(req) ?? "",
      state: params.get("state") ?? "",
      code: params.get("code") ?? "",
      // Missing iss becomes "" and the contract rejects it before the
      // transaction is consumed or the code is exchanged.
      issuer: params.get("iss") ?? "",
    },
    {
      consume: async (handle, stateValue) => {
        try {
          const transaction = await store.consumeTransaction(handle, stateValue);
          if (transaction) state.returnTo = transaction.returnTo;
          return transaction;
        } catch (error) {
          if (error instanceof AdminAuthStoreUnavailable) state.storeUnavailable = true;
          throw error;
        }
      },
      exchange: (form) => exchangeTokenForm(form),
      identify: async (accessToken) => {
        const raw = await fetchCurrentUserRaw(accessToken);
        state.profile = parseAdminUser(raw);
        return raw;
      },
      createSession: async (session) => {
        if (!state.profile || state.profile.id !== session.actorId) {
          throw new Error("identity profile unavailable");
        }
        const sessionId = createOpaqueId();
        try {
          await store.createSession(sessionId, { ...session, user: state.profile });
        } catch (error) {
          if (error instanceof AdminAuthStoreUnavailable) state.storeUnavailable = true;
          throw error;
        }
        return sessionId;
      },
    },
  );

  if (!finished) {
    if (state.storeUnavailable) return fail("auth_store_unavailable");
    if (params.get("iss") !== "https://discord.com") return fail("invalid_issuer");
    return fail("exchange_failed");
  }

  const res = NextResponse.redirect(new URL(safeReturnTo(state.returnTo), req.nextUrl.origin));
  res.headers.set("Cache-Control", "private, no-store");
  clearPendingCookie(res, req);
  setSessionCookie(res, req, finished.sessionId, finished.expiresAt);
  return res;
}
