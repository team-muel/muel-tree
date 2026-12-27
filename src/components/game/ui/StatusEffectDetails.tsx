"use client";

import { STATUS_EFFECTS } from "@/config/status-effects";
import type { Mood } from "@/config/design-tokens";

/** Independent, in-flow disclosure for the same own-player effects shown on the token.
 * Native details/summary works with touch and keyboard even where hover is unavailable.
 * It is deliberately never nested in a selectable token button.
 */
export function StatusEffectDetails({ effects, mood = "dark" }: { effects: string[]; mood?: Mood }) {
  const known = [...new Set(effects)].filter(id => Object.hasOwn(STATUS_EFFECTS, id)).map(id => STATUS_EFFECTS[id]!);
  if (known.length === 0) return null;
  const light = mood === "light";
  return (
    <div className="relative z-30 mx-auto w-full max-w-sm px-2 pb-2" onClick={e => e.stopPropagation()}>
      <details className={`rounded-lg border text-xs ${light ? "border-[#2b2118]/20 bg-[#fffdf7] text-[#2b2118]" : "border-white/15 bg-[#15131e] text-white"}`}>
        <summary className={`min-h-11 scroll-mt-24 scroll-mb-32 cursor-pointer rounded-md px-3 py-3 font-semibold focus-visible:outline-hidden focus-visible:ring-2 ${light ? "focus-visible:ring-[#2b2118]" : "focus-visible:ring-white/70"}`}>
          내 상태 상세 ({known.length})
        </summary>
        <ul className="space-y-2 border-t border-current/15 px-3 py-3">
          {known.map(effect => (
            <li key={effect.id}>
              <div className="font-semibold"><span aria-hidden="true">{effect.icon}</span> {effect.label}</div>
              <p className={`mt-1 leading-relaxed ${light ? "text-[#2b2118]/80" : "text-white/80"}`}>{effect.description}</p>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
