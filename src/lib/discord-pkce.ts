/** RFC 7636 S256. Web Crypto is required; there is no weaker fallback. */
export async function createDiscordPkce() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  // Lowercase hex is an RFC 7636 unreserved string, with 256 bits of entropy.
  const verifier = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { verifier, challenge: await discordPkceChallenge(verifier) };
}

export async function discordPkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
