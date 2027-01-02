// Server-owned store for admin OAuth transactions and sessions.
//
// The browser only ever holds opaque ids (pending-transaction handle and
// session id) in httpOnly cookies. The PKCE verifier, state, Discord
// access token, and user profile live here, in the shared Supabase
// database, sealed with the server secret and keyed by SHA-256 hashes of
// the opaque ids. Because the store is shared, a transaction created by
// one instance can be consumed by another, consumption is a single
// atomic DELETE ... RETURNING (exactly one caller wins, across
// instances), and a session can be invalidated server-side at any time
// by deleting its row — independent of the browser cookie.
//
// There is deliberately no refresh token anywhere in this store: a
// session's absolute expiry is min(30 minutes, Discord expires_in), set
// by the web OAuth contract, and expiry means signing in again.
//
// Tables, row/byte limits and idle cleanup: muel-bot
// supabase/migrations/20270102030000_muel_admin_auth.sql. Inserts go through
// two database functions that count under a lock, so the limits hold across
// instances; a full store refuses (AdminAuthStoreFull) and never evicts a live
// session. If the store cannot be reached, every operation throws
// AdminAuthStoreUnavailable and login fails closed.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { WebAdminSession, WebOAuthTransaction } from "@/lib/muel-web-admin-contract";
import { getServerSupabase } from "@/lib/server-supabase";
import { accountLabel, hashOpaque, sealValue, unsealValue } from "@/lib/admin/seal";

export type AdmissionKind = "pending" | "session";
export type AdmissionRefusal = "byte" | "global" | "account" | "source_local" | "invalid" | "duplicate" | "unavailable";

/** Count-only structured events: aggregate by kind/reason, never emit tokens, IDs or source values. */
export function recordRefusal(kind: AdmissionKind, reason: AdmissionRefusal) {
  console.info("[admin-auth] admission_refused", { kind, reason, count: 1 });
}

export class AdminAuthPayloadTooLarge extends Error {
  constructor() {
    super("admin auth payload too large");
    this.name = "AdminAuthPayloadTooLarge";
  }
}

export class AdminAuthStoreUnavailable extends Error {
  constructor() {
    super("admin auth store unavailable");
    this.name = "AdminAuthStoreUnavailable";
  }
}

/** The store works but has no room: for everyone, or for this account. */
export class AdminAuthStoreFull extends Error {
  constructor(readonly scope: "all" | "account") {
    super("admin auth store full");
    this.name = "AdminAuthStoreFull";
  }
}

export type AdminUserProfile = {
  id: string;
  username: string;
  globalName: string | null;
  avatar: string | null;
};

/** Pending OAuth transaction plus the post-login landing path. */
export type StoredTransaction = WebOAuthTransaction & { returnTo: string };

/** Server-side session record. No refresh token is ever stored. */
export type StoredSession = WebAdminSession & { user: AdminUserProfile };

// Bounds include JSON quotes and any escaping; checking raw string length
// alone undercounts NUL/control chars, quotes, backslashes and surrogates.
// Explicit projection prevents extra upstream object keys from being sealed.
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
function boundedString(value: string, max: number) {
  if (typeof value !== "string") throw new AdminAuthStoreUnavailable();
  if (jsonBytes(value) > max) throw new AdminAuthPayloadTooLarge();
  return value;
}
function optionalString(value: string | null, max: number) {
  return value === null ? null : boundedString(value, max);
}
function boundedTime(value: number) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) throw new AdminAuthStoreUnavailable();
  return value;
}
export const ADMIN_AUTH_SEALED_LIMITS = { pending: 4096, session: 8192 } as const;

export function sealAdminTransaction(secret: string, tx: StoredTransaction) {
  return sealChecked(secret, "pending", {
    state: boundedString(tx.state, 45),
    verifier: boundedString(tx.verifier, 45),
    clientId: boundedString(tx.clientId, 24),
    redirectUri: boundedString(tx.redirectUri, 1026),
    returnTo: boundedString(tx.returnTo, 1538),
    expiresAt: boundedTime(tx.expiresAt),
  });
}

export function sealAdminSession(secret: string, session: StoredSession) {
  return sealChecked(secret, "session", {
    actorId: boundedString(session.actorId, 24),
    accessToken: boundedString(session.accessToken, 4098),
    expiresAt: boundedTime(session.expiresAt),
    user: {
      id: boundedString(session.user.id, 24),
      username: boundedString(session.user.username, 386),
      globalName: optionalString(session.user.globalName, 386),
      avatar: optionalString(session.user.avatar, 130),
    },
  });
}

function sealChecked(secret: string, kind: AdmissionKind, payload: object) {
  // GCM: 12-byte IV ->16 chars, 16-byte tag ->22 chars, 2 dots;
  // unpadded base64url ciphertext has ceil(4*n/3) chars for n plaintext bytes.
  if (40 + Math.ceil(4 * jsonBytes(payload) / 3) > ADMIN_AUTH_SEALED_LIMITS[kind]) {
    throw new AdminAuthPayloadTooLarge();
  }
  const sealed = sealValue(secret, payload);
  if (Buffer.byteLength(sealed) > ADMIN_AUTH_SEALED_LIMITS[kind]) throw new AdminAuthPayloadTooLarge();
  return sealed;
}

export interface AdminAuthStore {
  createTransaction(handle: string, transaction: StoredTransaction): Promise<void>;
  /**
   * Atomically consume the transaction bound to this browser handle and
   * state. Returns null when it is unknown, expired, already consumed,
   * or the state does not match. Exactly one concurrent caller (in any
   * instance) can receive the transaction.
   */
  consumeTransaction(handle: string, state: string): Promise<StoredTransaction | null>;
  /** Free the place of a login this browser started and will not finish. Best effort. */
  dropTransaction(handle: string): Promise<void>;
  createSession(sessionId: string, session: StoredSession): Promise<void>;
  getSession(sessionId: string): Promise<StoredSession | null>;
  /** Independent server-side invalidation; idempotent. */
  deleteSession(sessionId: string): Promise<void>;
}

const TRANSACTIONS = "muel_admin_oauth_transactions";
const SESSIONS = "muel_admin_sessions";

export function createSupabaseAdminAuthStore(
  secret: string,
  db?: SupabaseClient,
): AdminAuthStore {
  const client = () => {
    if (db) return db;
    try {
      return getServerSupabase();
    } catch {
      throw new AdminAuthStoreUnavailable();
    }
  };

  async function admit(kind: AdmissionKind, fn: string, args: Record<string, string>) {
    let result;
    try { result = await client().rpc(fn, args); }
    catch { recordRefusal(kind, "unavailable"); throw new AdminAuthStoreUnavailable(); }
    const { data, error } = result;
    if (!error && data === "ok") return;
    if (!error && data === "full") { recordRefusal(kind, "global"); throw new AdminAuthStoreFull("all"); }
    if (!error && data === "account_full") { recordRefusal(kind, "account"); throw new AdminAuthStoreFull("account"); }
    if (!error && data === "payload_too_large") { recordRefusal(kind, "byte"); throw new AdminAuthPayloadTooLarge(); }
    recordRefusal(kind, !error && data === "invalid" ? "invalid" : !error && data === "duplicate" ? "duplicate" : "unavailable");
    throw new AdminAuthStoreUnavailable();
  }

  return {
    async createTransaction(handle, transaction) {
      let payload: string;
      try { payload = sealAdminTransaction(secret, transaction); }
      catch (error) { recordRefusal("pending", error instanceof AdminAuthPayloadTooLarge ? "byte" : "invalid"); throw error; }
      await admit("pending", "muel_admin_auth_admit_transaction", {
        p_handle_hash: hashOpaque(handle),
        p_state_hash: hashOpaque(transaction.state),
        p_payload: payload,
        p_expires_at: new Date(transaction.expiresAt).toISOString(),
      });
    },

    async consumeTransaction(handle, state) {
      // One DELETE statement filtered by handle + state + expiry, with
      // RETURNING: atomic in Postgres, so concurrent callbacks (same or
      // different instances) cannot both obtain the verifier.
      const { data, error } = await client()
        .from(TRANSACTIONS)
        .delete()
        .eq("handle_hash", hashOpaque(handle))
        .eq("state_hash", hashOpaque(state))
        .gt("expires_at", new Date().toISOString())
        .select("payload");
      if (error) throw new AdminAuthStoreUnavailable();
      const rows = (data as { payload: string }[] | null) ?? [];
      if (rows.length !== 1) return null;
      return unsealValue<StoredTransaction>(secret, rows[0].payload);
    },

    async dropTransaction(handle) {
      try {
        await client().from(TRANSACTIONS).delete().eq("handle_hash", hashOpaque(handle));
      } catch {
        // It expires by itself within five minutes.
      }
    },

    async createSession(sessionId, session) {
      let payload: string;
      try { payload = sealAdminSession(secret, session); }
      catch (error) { recordRefusal("session", error instanceof AdminAuthPayloadTooLarge ? "byte" : "invalid"); throw error; }
      await admit("session", "muel_admin_auth_admit_session", {
        p_session_id_hash: hashOpaque(sessionId),
        p_account_hash: accountLabel(secret, session.actorId),
        p_payload: payload,
        p_expires_at: new Date(session.expiresAt).toISOString(),
      });
    },

    async getSession(sessionId) {
      const { data, error } = await client()
        .from(SESSIONS)
        .select("payload")
        .eq("session_id_hash", hashOpaque(sessionId))
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (error) throw new AdminAuthStoreUnavailable();
      if (!data) return null;
      return unsealValue<StoredSession>(secret, (data as { payload: string }).payload);
    },

    async deleteSession(sessionId) {
      const { error } = await client()
        .from(SESSIONS)
        .delete()
        .eq("session_id_hash", hashOpaque(sessionId));
      if (error) throw new AdminAuthStoreUnavailable();
    },
  };
}
