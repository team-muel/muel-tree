// Neutral numbered marks, never display model/provider identities.
export function aiMark(displayName: string): { glyph: string; bg: string } {
  const number = Number(displayName.match(/(\d+)\s*$/)?.[1] ?? 0);
  return { glyph: number > 0 ? String(number) : "✦", bg: `hsl(${(number * 47 + 210) % 360} 34% 36%)` };
}

/** Server contract: solo tables may use all remaining seats; multiplayer up to 3. */
export function mercenaryCapacity(total: number, aiCount: number, maxPlayers: number): number {
  const humans = total - aiCount;
  if (humans < 1) return 0;
  const cap = humans === 1 ? maxPlayers - 1 : 3;
  return Math.max(0, Math.min(maxPlayers - total, cap - aiCount));
}
