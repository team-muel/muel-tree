// Neutral numbered marks, never display model/provider identities.
export function aiMark(displayName: string): { glyph: string; bg: string } {
  const number = Number(displayName.match(/(\d+)\s*$/)?.[1] ?? 0);
  return { glyph: number > 0 ? String(number) : "✦", bg: `hsl(${(number * 47 + 210) % 360} 34% 36%)` };
}
