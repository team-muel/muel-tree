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
// Tables: supabase/migrations/006_admin_auth_sessions.sql (idempotent
// SQL-Editor copy; the canonical migration belongs in muel-bot and has
// NOT been applied by adding that file). Until it is applied, every
// operation here throws AdminAuthStoreUnavailable and login fails closed
// with a setup state instead of falling back to cookie-held tokens.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { WebAdminSession, WebOAuthTransaction } from "@/lib/muel-web-admin-contract";
import { getServerSupabase } from "@/lib/server-supabase";
import { hashOpaque, sealValue, unsealValue } from "@/lib/admin/seal";

export class AdminAuthStoreUnavailable extends Error {
  constructor() {
    super("admin auth store unavailable");
    this.name = "AdminAuthStoreUnavailable";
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

export interface AdminAuthStore {
  createTransaction(handle: string, transaction: StoredTransaction): Promise<void>;
  /**
   * Atomically consume the transaction bound to this browser handle and
   * state. Returns null when it is unknown, expired, already consumed,
   * or the state does not match. Exactly one concurrent caller (in any
   * instance) can receive the transaction.
   */
  consumeTransaction(handle: string, state: string): Promise<StoredTransaction | null>;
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

  // Opportunistic expiry cleanup so the tables stay bounded without a
  // cron. Best effort: a cleanup failure never blocks the real operation,
  // and expired rows are unusable either way (expiry is in every filter).
  async function pruneExpired(table: string, nowIso: string) {
    try {
      await client().from(table).delete().lt("expires_at", nowIso);
    } catch {
      // Ignored: see above.
    }
  }

  return {
    async createTransaction(handle, transaction) {
      const nowIso = new Date().toISOString();
      await pruneExpired(TRANSACTIONS, nowIso);
      const { error } = await client().from(TRANSACTIONS).insert({
        handle_hash: hashOpaque(handle),
        state_hash: hashOpaque(transaction.state),
        payload: sealValue(secret, transaction),
        expires_at: new Date(transaction.expiresAt).toISOString(),
      });
      if (error) throw new AdminAuthStoreUnavailable();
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

    async createSession(sessionId, session) {
      const nowIso = new Date().toISOString();
      await pruneExpired(SESSIONS, nowIso);
      const { error } = await client().from(SESSIONS).insert({
        session_id_hash: hashOpaque(sessionId),
        payload: sealValue(secret, session),
        expires_at: new Date(session.expiresAt).toISOString(),
      });
      if (error) throw new AdminAuthStoreUnavailable();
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
