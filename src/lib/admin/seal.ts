// Server-only AES-256-GCM sealing for admin auth payloads stored in the
// shared database (OAuth transactions and sessions). The database holds
// only sealed payloads plus SHA-256 lookup hashes, so a database read
// alone exposes neither Discord tokens nor PKCE verifiers; the sealing
// secret stays in server env. Rotating the secret invalidates every
// stored transaction/session (fail-closed re-login).

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

function sealKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function sealValue(secret: string, payload: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(secret), iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export function unsealValue<T>(secret: string, sealed: string): T | null {
  try {
    const [iv, tag, ciphertext] = sealed.split(".").map((part) => Buffer.from(part, "base64url"));
    if (!iv || !tag || !ciphertext) return null;
    const decipher = createDecipheriv("aes-256-gcm", sealKey(secret), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** Lookup hash for an opaque handle/session id/state. Never store the raw value as a key. */
export function hashOpaque(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Per-account label for the session limit. Keyed, because a plain hash of a
 * Discord id could be reversed by trying every id.
 */
export function accountLabel(secret: string, userId: string): string {
  return createHmac("sha256", sealKey(secret)).update(`admin-account:${userId}`, "utf8").digest("hex");
}

/** 32 random bytes, base64url — the 43-char opaque shape the web OAuth contract requires. */
export function createOpaqueId(): string {
  return randomBytes(32).toString("base64url");
}

export const OPAQUE_ID = /^[A-Za-z0-9_-]{43}$/;

export function isOpaqueId(value: unknown): value is string {
  return typeof value === "string" && OPAQUE_ID.test(value);
}
