/* eslint-disable @next/next/no-img-element */
"use client";

/**
 * PlayerToken — "캐릭터가 보이는 테이블"의 기본 단위 (Feign 경험 구조 차용).
 *
 * 아바타(있으면) 또는 이니셜 토큰 + 이름 + 상태(생존/사망/선택)를 하나의
 * 시각 단위로. 아침 명단·투표·의심·밤 능력 등 모든 대상 그리드가 이걸 쓴다.
 *
 * 모션 (2026-06-11): 입장 = fade+zoom, 죽음 = 쓰러짐(기울며 가라앉음 — transition,
 * alive 플래그가 뒤집히는 순간 자동 재생), 선택 = 광휘 전환. reduced-motion 존중.
 */

import { useEffect, useRef, useState } from "react";
import { initialShake, advanceShake } from "@/lib/react19-lifecycle";
import type { Mood } from "@/config/design-tokens";
import { STATUS_EFFECTS } from "@/config/status-effects";

function initialOf(name: string): string {
  const t = name.trim();
  return t ? Array.from(t)[0].toUpperCase() : "?";
}

// AI 용병 토큰 시각 (ADR-005) — 로고 복제 없이 브랜드 컬러 + 제너릭 글리프.
// 모델명은 토큰 이름 라벨이 표시하므로 여기선 색/글리프로 정체만 드러낸다.
const AI_PROVIDER_VIS: Record<string, { glyph: string; bg: string }> = {
  chatgpt: { glyph: "✺", bg: "#10a37f" },
  gemini: { glyph: "✦", bg: "#3b82f6" },
  claude: { glyph: "✳", bg: "#d97757" },
};

export function PlayerToken({
  name,
  avatarUrl,
  alive = true,
  selected = false,
  selectedGlow = "ring-2 ring-amber-300/70 shadow-[0_0_24px_rgba(252,211,77,0.35)]",
  pickable = false,
  disabled = false,
  mood = "dark",
  sub,
  onClick,
  onInspect,
  movable = false,
  idleDelayMs,
  chrome = true,
  guess = null,
  onGuessChange,
  isGuessingEdit = false,
  onToggleGuessingEdit,
  votedStamp = false,
  suspicionStamp = false,
  abilityStamp = false,
  effects = [],
  ready = false,
  isAi = false,
  aiProvider = null,
}: {
  name: string;
  avatarUrl?: string | null;
  alive?: boolean;
  selected?: boolean;
  /** 선택 시 광휘 클래스 (GLOW.select* 토큰 주입). */
  selectedGlow?: string;
  /** 지목 가능한 대상 — 클릭 가능함을 드러내는 어포던스(테두리·호버 리프트). */
  pickable?: boolean;
  disabled?: boolean;
  mood?: Mood;
  /** 토큰 아래 보조 라벨 (직업·상태 등). */
  sub?: React.ReactNode;
  onClick?: () => void;
  /**
   * 보조 인터랙션(R3 준비) — 롱프레스/우클릭으로 발화. onClick(지목)과 채널 분리.
   * 직업 추측 시트를 여는 자리. 지금은 호출부가 주입하지 않아 비활성(스캐폴딩).
   */
  onInspect?: () => void;
  /**
   * true 면 토큰을 커서/터치로 끌어 무대 위 위치를 옮길 수 있다 (사소한 장난 — 순수
   * 시각). 드래그=이동 / 짧은 탭=onClick(지목) / 롱프레스=onInspect 로 제스처 분리.
   */
  movable?: boolean;
  /** Feign식 idle 부유의 위상차(ms). 생존 토큰만 숨쉰다. undefined = 부유 없음. */
  idleDelayMs?: number;
  /**
   * false 면 카드 테두리·배경 없이 아바타+이름만 — 무대 바닥에 "서 있는"
   * Feign 식 캐릭터 표현 (로비·랜딩의 배회 무대용). 지목 무대는 true(카드) 유지.
   */
  chrome?: boolean;
  guess?: "angel" | "demon" | null;
  onGuessChange?: (g: "angel" | "demon" | null) => void;
  isGuessingEdit?: boolean;
  onToggleGuessingEdit?: () => void;
  votedStamp?: boolean;
  suspicionStamp?: boolean;
  abilityStamp?: boolean;
  effects?: string[];
  ready?: boolean;
  /** AI 용병 토큰 — 아바타 대신 프로바이더 브랜드 마크를 렌더한다(ADR-005). */
  isAi?: boolean;
  aiProvider?: string | null;
}) {
  const light = mood === "light";
  const ink = light ? "text-[#2b2118]" : "text-white";
  const inkFaint = light ? "text-[#8a7a64]" : "text-white/40";
  // 무대 위 "서 있는" 깊이(B, 2026-06-27): 평평한 유리원 → 위에서 빛 받는 가장자리(border-t)+바닥
  // 그림자(grounding). 광휘(glow)가 아니라 입체감 — 의미-순간 글로우 원칙(GLOW)은 selected 에만 유지.
  const tokenBase = light
    ? "border-[#2b2118]/15 border-t-[#2b2118]/25 bg-white/70 shadow-[0_6px_16px_rgba(80,60,20,0.14)]"
    : "border-white/15 border-t-white/30 bg-white/8 shadow-[0_6px_16px_rgba(0,0,0,0.45)]";
  const cardBase = light
    ? "border-[#2b2118]/10 bg-white/45 hover:bg-white/65"
    : "border-white/10 bg-black/20 hover:bg-white/6";
  // 쓰러짐: 기울고(rotate) 살짝 가라앉으며(translate) 빛이 빠진다(grayscale).
  const deadFx = "motion-safe:rotate-12 motion-safe:translate-y-0.5 opacity-45 grayscale";
  // 지목 어포던스: "이건 누를 수 있다" — 상시 링 + 호버 리프트. 흰 글자만 떠
  // 무엇을 클릭할지 모르던 문제(2026-06-11)를 색이 아니라 형태로 해결.
  const pickFx = light
    ? "ring-1 ring-[#2b2118]/20 hover:-translate-y-0.5 hover:bg-white/75 hover:ring-[#2b2118]/45 hover:shadow-[0_10px_24px_rgba(80,60,20,0.18)]"
    : "ring-1 ring-white/15 hover:-translate-y-0.5 hover:bg-white/10 hover:ring-white/40";

  const idleFloat = alive && idleDelayMs !== undefined;
  // chromeless 는 카드가 없는 대신 아바타가 한 단계 크다 — 무대 위 존재감.
  const avatarSize = chrome ? "h-12 w-12" : "h-14 w-14";

  // 통합 제스처 상태머신 — 한 포인터 위에 세 채널을 안전히 얹는다.
  //   짧은 탭         → onClick (지목)
  //   롱프레스(450ms) → onInspect (정체 추측 시트)  / 우클릭도 동일
  //   끌기(movable)   → 위치 이동 (offset)
  // 이동·롱프레스가 발화하면 그 포인터의 click 은 소비(지목으로 새지 않게).
  const DRAG_THRESHOLD = 6;
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [motion, setMotion] = useState(() => initialShake(votedStamp, suspicionStamp, ready));
  if (motion.voted !== votedStamp || motion.suspicion !== suspicionStamp || motion.ready !== ready) {
    setMotion(advanceShake(motion, votedStamp, suspicionStamp, ready));
  }
  const shake = motion.active;
  useEffect(() => {
    if (!shake) return;
    const revision = motion.revision;
    const timer = setTimeout(() => setMotion(current =>
      current.revision === revision ? { ...current, active: false } : current
    ), 400);
    return () => clearTimeout(timer);
  }, [shake, motion.revision]);
  const press = useRef<{ x: number; y: number; base: { x: number; y: number }; moved: boolean; drag: boolean } | null>(null);
  const longTimer = useRef<number | null>(null);
  const consumed = useRef(false); // 이번 포인터에서 click 을 막을지

  const clearLong = () => {
    if (longTimer.current != null) {
      clearTimeout(longTimer.current);
      longTimer.current = null;
    }
  };
  const interactive = Boolean(onClick || onInspect || movable);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!interactive) return;
    consumed.current = false;
    press.current = { x: e.clientX, y: e.clientY, base: offset, moved: false, drag: false };
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* capture 미지원 — 무시 */
    }
    if (onInspect) {
      clearLong();
      longTimer.current = window.setTimeout(() => {
        if (press.current && !press.current.moved) {
          consumed.current = true;
          onInspect();
        }
      }, 450);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    if (!p.moved && Math.abs(dx) + Math.abs(dy) > DRAG_THRESHOLD) {
      p.moved = true;
      clearLong(); // 움직였으면 롱프레스(검사) 취소
      if (movable) {
        p.drag = true;
        setDragging(true);
      }
    }
    if (p.drag && movable) {
      setOffset({ x: p.base.x + dx, y: p.base.y + dy });
    }
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    const p = press.current;
    clearLong();
    if (p) {
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (Math.abs(dx) + Math.abs(dy) > 10) {
        consumed.current = true;
      }
      if (p.drag) consumed.current = true;
      setDragging(false);
    }
    press.current = null;
  };
  const handleContextMenu = (e: React.MouseEvent) => {
    if (!onInspect) return;
    e.preventDefault();
    consumed.current = true;
    onInspect();
  };
  const interactiveHandlers = interactive
    ? {
        onPointerDown,
        onPointerMove,
        onPointerUp: onPointerEnd,
        onPointerCancel: onPointerEnd,
        onContextMenu: handleContextMenu,
      }
    : {};
  const handleClick = () => {
    if (consumed.current) {
      consumed.current = false; // 이동/롱프레스가 소비 — 지목 무시
      return;
    }
    onClick?.();
  };
  const moved = offset.x !== 0 || offset.y !== 0;
  const offsetStyle = moved ? { transform: `translate(${offset.x}px, ${offset.y}px)` } : undefined;
  const movableCursor = movable ? (dragging ? "cursor-grabbing" : "cursor-grab") : "";
  const guessFx =
    guess === "demon"
      ? "ring-2 ring-black/70 shadow-[0_0_22px_rgba(0,0,0,0.55)]"
      : guess === "angel"
        ? "ring-2 ring-white/70 shadow-[0_0_22px_rgba(255,255,255,0.28)]"
        : "";

  // AI 용병: 아바타 대신 프로바이더 브랜드 마크(브랜드 컬러 + 제너릭 글리프).
  const aiVis = isAi && aiProvider ? AI_PROVIDER_VIS[aiProvider] ?? null : null;
  const avatarStyle: React.CSSProperties | undefined =
    idleFloat || aiVis
      ? {
          ...(idleFloat ? { animationDelay: `${idleDelayMs}ms` } : {}),
          ...(aiVis ? { backgroundColor: aiVis.bg, color: "#fff", borderColor: "rgba(255,255,255,0.35)" } : {}),
        }
      : undefined;

  const knownEffects = [...new Set(effects)].filter(id => Object.hasOwn(STATUS_EFFECTS, id));
  const body = (
    <>
      {/* 낙인 (Stamps) */}
      {(votedStamp || suspicionStamp) && (
        <span
          className={`absolute -top-1.5 -left-1.5 z-10 flex h-6 w-6 items-center justify-center rounded-full border text-xs font-bold text-white shadow-[0_0_12px_rgba(99,102,241,0.45)] ${
            votedStamp
              ? "border-rose-400 bg-rose-600 shadow-[0_0_12px_rgba(244,63,94,0.6)]"
              : "border-indigo-300 bg-indigo-600"
          }`}
          aria-label={votedStamp ? "투표 대상" : "의심 대상"}
        >
          {votedStamp ? "표" : "?"}
        </span>
      )}
      {abilityStamp && (
        <span className="absolute -top-1.5 -right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-purple-600 text-white text-xs font-bold border border-purple-400 shadow-[0_0_12px_rgba(168,85,247,0.6)] animate-pulse z-10">
          ⚡
        </span>
      )}

      {/* 추측 뱃지 — 진영 추측이 어느 배경에서도 또렷이 보이게(링만으론 검정/어두움이 안 보였다). */}
      {guess && (
        <span
          className={`absolute -bottom-1 -left-1 z-20 rounded-full border px-1.5 py-0.5 text-[0.5625rem] font-bold leading-none shadow-md ${
            guess === "demon"
              ? "border-white/50 bg-black text-white"
              : "border-black/40 bg-white text-slate-900"
          }`}
          aria-label={guess === "demon" ? "악마로 추측" : "천사로 추측"}
        >
          {guess === "demon" ? "악마?" : "천사?"}
        </span>
      )}

      {/* 영구 추측 그라데이션 스타일 */}
      {guess === "demon" && (
        <>
          <div className="absolute top-0 inset-x-0 h-4 bg-linear-to-b from-black/80 to-transparent rounded-t-xl border-t border-black/40 pointer-events-none" />
          <div className="absolute bottom-0 inset-x-0 h-4 bg-linear-to-t from-black/80 to-transparent rounded-b-xl border-b border-black/40 pointer-events-none" />
        </>
      )}
      {guess === "angel" && (
        <>
          <div className="absolute top-0 inset-x-0 h-4 bg-linear-to-b from-white/30 to-transparent rounded-t-xl border-t border-white/20 pointer-events-none" />
          <div className="absolute bottom-0 inset-x-0 h-4 bg-linear-to-t from-white/30 to-transparent rounded-b-xl border-b border-white/20 pointer-events-none" />
        </>
      )}

      {/* 추측 에디터 (Black/Reset/White 유리색 그라데이션 버튼) */}
      {isGuessingEdit && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onGuessChange?.("demon");
              onToggleGuessingEdit?.();
            }}
            className="absolute top-0 inset-x-0 h-[33.3%] bg-linear-to-b from-black/95 to-black/75 backdrop-blur-md text-white text-[10px] font-bold flex items-center justify-center rounded-t-xl border-t border-black/50 cursor-pointer hover:from-black hover:to-black/85 transition z-20"
          >
            악마 (Black)
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onGuessChange?.(null);
              onToggleGuessingEdit?.();
            }}
            className="absolute top-[33.3%] inset-x-0 h-[33.4%] bg-white/10 backdrop-blur-md text-white/80 text-[10px] font-bold flex items-center justify-center cursor-pointer hover:bg-white/20 transition z-20 border-y border-white/6"
          >
            초기화 (Reset)
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onGuessChange?.("angel");
              onToggleGuessingEdit?.();
            }}
            className="absolute bottom-0 inset-x-0 h-[33.3%] bg-linear-to-t from-white/95 to-white/75 backdrop-blur-md text-slate-900 text-[10px] font-bold flex items-center justify-center rounded-b-xl border-b border-white/50 cursor-pointer hover:from-white hover:to-white/85 transition z-20"
          >
            천사 (White)
          </button>
        </>
      )}

      <span
        style={avatarStyle}
        className={`relative inline-flex ${avatarSize} items-center justify-center overflow-hidden rounded-full border text-base font-semibold backdrop-blur-xs transition-all duration-500 ${tokenBase} ${ink} ${
          selected ? selectedGlow : ""
        } ${!alive ? deadFx : ""} ${idleFloat ? "gomdori-stage-idle" : ""}`}
      >
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
        ) : aiVis ? (
          <span aria-hidden="true" className="text-lg leading-none">{aiVis.glyph}</span>
        ) : (
          initialOf(name)
        )}
        {!alive ? (
          <span
            aria-hidden="true"
            className={`absolute inset-0 flex items-center justify-center text-lg motion-safe:animate-in motion-safe:fade-in motion-safe:duration-700 ${
              light ? "text-[#2b2118]/70" : "text-white/70"
            }`}
          >
            ✕
          </span>
        ) : null}
      </span>
      {/* 상태 이상 뱃지 목록 (하드코딩 배제) */}
      {knownEffects.length > 0 && (
        <div className="mt-1.5 flex flex-wrap justify-center gap-1">
          {knownEffects.map((effId) => {
            const eff = STATUS_EFFECTS[effId];
            if (!eff) return null;
            return (
              <div key={effId} className="group relative flex items-center justify-center">
                <span
                  title={eff.label}
                  role="img"
                  aria-label={eff.label}
                  className={`inline-flex h-5 w-5 items-center justify-center rounded-full border text-[10px] font-bold shadow-md cursor-help ${eff.badgeClass}`}
                >
                  {eff.icon}
                </span>
                {/* 툴팁 오버레이 */}
                <div aria-hidden="true" className="absolute bottom-6 left-1/2 z-30 hidden w-32 -translate-x-1/2 rounded-sm bg-slate-950/95 px-2 py-1.5 text-[10px] text-white shadow-xl ring-1 ring-white/10 group-hover:block pointer-events-none">
                  <div className="font-bold text-center border-b border-white/10 pb-0.5 mb-1">{eff.label}</div>
                  <div className="text-white/70 leading-4 text-center">{eff.description}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <span
        className={`block w-full truncate text-sm font-medium transition-colors duration-500 ${alive ? ink : inkFaint}`}
      >
        {name}
      </span>
      {sub ? <span className={`block text-[0.625rem] uppercase tracking-wider ${inkFaint}`}>{sub}</span> : null}
    </>
  );

  const enter =
    "motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95 motion-safe:duration-300";
  const frame = chrome
    ? `gap-2 rounded-xl border p-3 ${cardBase}`
    : "gap-1.5 p-1";

  if (!onClick) {
    return (
      <div
        {...interactiveHandlers}
        style={offsetStyle}
        className={`relative flex flex-col items-center text-center transition-all duration-500 ${frame} ${enter} ${
          movable ? `touch-none ${movableCursor}` : ""
        } ${dragging ? "z-30" : ""} ${guessFx} ${shake ? "gomdori-shake" : ""}`}
      >
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      {...interactiveHandlers}
      style={offsetStyle}
      disabled={disabled}
      className={`relative flex w-full flex-col items-center text-center transition-all duration-300 ${frame} ${enter} ${
        movable ? `touch-none ${movableCursor}` : ""
      } ${dragging ? "z-30" : ""} ${
        selected && chrome ? selectedGlow : pickable && chrome && !disabled ? pickFx : ""
      } ${guessFx} ${disabled && !selected ? "cursor-not-allowed opacity-40" : ""} ${shake ? "gomdori-shake" : ""}`}
    >
      {body}
    </button>
  );
}
