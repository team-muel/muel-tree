"use client";

/**
 * LobbyPhase — 로비도 무대다 (Feign 구조). 참가자가 아바타 토큰으로 무대를
 * 배회하고(roam), 정보는 인게임 공표 배너와 같은 문법의 헤더 + 칩으로.
 * "친구 부르기"는 데스크톱=우측 패널 / 모바일=하단 시트 (BottomSheet 가
 * useDisplay().layout 으로 구조 분기). 모바일은 세로 단일 흐름의 별도 구조.
 * 로직(준비/시작/강퇴/나가기/초대 복사) 동일 — 배치만 오버홀 (2026-06-11 2차).
 */

import type { MatchSummary, NeutralMode, PlayerSummary } from "@/lib/game/api";
import {
  inviteAi,
  kickPlayer,
  leaveMatch,
  removeAi,
  removeAllAi,
  resolveNeutralMode,
  setReady,
  startMatch,
  updateMatchSettings,
} from "@/lib/game/api";
import { Button } from "@/components/game/ui/Button";
import { useMemo, useState } from "react";
import type { ActivitySession } from "@/components/ActivityLayout";
import { GOMDORI_RULES } from "@/config/gomdori-rules";
import { GameStage } from "@/components/game/ui/GameStage";
import { BottomSheet } from "@/components/game/ui/BottomSheet";
import { SettingsSheet } from "@/components/game/ui/SettingsSheet";
import { PaceSettings } from "@/components/game/ui/PaceSettings";
import { RoleCodex } from "@/components/game/ui/RoleCodex";
import { mercenaryCapacity } from "@/lib/game/ai-mark";
import { useDisplay } from "@/lib/game/display";

type LobbyPhaseProps = {
  session: ActivitySession;
  match: MatchSummary;
  players: PlayerSummary[];
  /** Unfiltered DB snapshot for server-equivalent capacity; Discord presence is visual only. */
  seatedPlayers?: PlayerSummary[];
  myPlayer: PlayerSummary | null;
  gameJwt: string;
  onLeave: () => void | Promise<void>;
};

// 메타 정보는 테두리 친 알약(chip) 대신 라벨-값 스택의 '스탯 스트립'으로 —
// 가는 구분선으로만 끊어 대시보드 헤더처럼 읽히게(촌스러운 알약 제거, 2026-06-16).
function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-[0.625rem] font-medium uppercase tracking-[0.14em] text-white/30">{label}</span>
      <span className="truncate text-sm font-semibold text-white/85">{value}</span>
    </div>
  );
}

function StatDivider() {
  return <span aria-hidden="true" className="h-7 w-px self-center bg-white/10" />;
}

function Requirement({ met, label }: { met: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className={`flex h-4 w-4 items-center justify-center rounded-full text-[0.625rem] ${
          met ? "bg-emerald-400/20 text-emerald-300" : "bg-white/5 text-white/30"
        }`}
      >
        {met ? "✓" : ""}
      </span>
      <span className={met ? "text-white/80" : "text-white/45"}>{label}</span>
      <span className="sr-only">{met ? "충족됨" : "미충족"}</span>
    </li>
  );
}

function hostName(players: PlayerSummary[], hostUserId: string | null): string {
  return players.find((player) => player.userId === hostUserId)?.displayName ?? "-";
}

// session 은 시그니처 호환을 위해 props 에 남아 있다 (내 정보는 myPlayer/무대 토큰이 표시).
export function LobbyPhase({ match, players, seatedPlayers = players, myPlayer, gameJwt, onLeave }: LobbyPhaseProps) {
  const [readyPending, setReadyPending] = useState(false);
  const [startPending, setStartPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [kickPending, setKickPending] = useState<string | null>(null);
  const [confirmKick, setConfirmKick] = useState<string | null>(null);
  const [leavePending, setLeavePending] = useState(false);
  const [neutralPending, setNeutralPending] = useState(false);
  const [dialoguePending, setDialoguePending] = useState(false);
  const [dialogueConfirmed, setDialogueConfirmed] = useState<{ matchId: string; previousSettings: MatchSummary['settings']; value: boolean } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aiPending, setAiPending] = useState(false);
  const [aiRemoving, setAiRemoving] = useState<string | null>(null);

  const { layout } = useDisplay();
  const hostLabel = useMemo(() => hostName(players, match.hostUserId), [match.hostUserId, players]);

  const isHost = myPlayer?.isHost;
  const total = players.length;
  // 인원 범위는 원본 기준 8~12 — 룰 매니페스트 단일 출처 (2026-06-11 확정).
  const minPlayers = GOMDORI_RULES.playerCount.min;
  const maxPlayers = GOMDORI_RULES.playerCount.max;
  const enoughPlayers = total >= minPlayers;
  const notTooMany = total <= maxPlayers;
  const nonHost = players.filter((p) => !p.isHost);
  const readyCount = nonHost.filter((p) => p.ready).length;
  const everyoneReady = nonHost.every((p) => p.ready);
  const canStart = enoughPlayers && notTooMany && everyoneReady;

  // AI 용병 (ADR-005) — 빈자리를 채운다.
  const aiPlayers = players.filter((p) => p.isAi);
  const openSeats = mercenaryCapacity(seatedPlayers.length, seatedPlayers.filter((p) => p.isAi).length, maxPlayers);
  const canInviteAi = !!isHost && openSeats > 0;

  const serverDialogue = match.settings.aiDialogue === undefined || match.settings.aiDialogue === true;
  const aiDialogue = dialogueConfirmed?.matchId === match.id && match.settings === dialogueConfirmed.previousSettings
    ? dialogueConfirmed.value : serverDialogue;
  async function setDialogue(enabled: boolean) {
    if (!gameJwt || !match.id || !isHost || dialoguePending || neutralPending || enabled === aiDialogue) return;
    setActionError(null);
    setDialoguePending(true);
    try {
      const result = await updateMatchSettings(match.id, { aiDialogue: enabled }, gameJwt);
      const confirmed = result.match.settings.aiDialogue;
      if (confirmed !== enabled) throw new Error("AI 용병 대화 설정을 확인하지 못했어요.");
      setDialogueConfirmed({ matchId: match.id, previousSettings: match.settings, value: confirmed });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "설정 변경 실패");
    } finally {
      setDialoguePending(false);
    }
  }

  // 중립(파스아) 등장 모드 (M3-1, 결정 잠금 #2). auto = 존재를 알 수 없는 확률 등장.
  // 등장 자격(8인+)은 최소 시작 인원과 일치 — playerCount.min 단일 출처.
  const neutralMode = resolveNeutralMode(match.settings);
  const neutralEligible = total >= minPlayers;

  // 인원별 진영 구성 미리보기 (match-start generateRoles 와 동기화: 악마팀 항상 2 =
  // 악마 변종 1 + 조력자 1, 나머지는 천사 풀 추첨. 중립은 등장 시 천사 슬롯 1 대체).
  const composition =
    enoughPlayers && notTooMany
      ? {
          demons: 2,
          angels: total - 2 - (neutralEligible && neutralMode === "on" ? 1 : 0),
          neutral: !neutralEligible || neutralMode === "off"
            ? ("none" as const)
            : neutralMode === "on"
              ? ("one" as const)
              : ("unknown" as const),
        }
      : null;

  async function setNeutral(mode: NeutralMode) {
    if (!gameJwt || !match.id || neutralPending || dialoguePending || mode === neutralMode) return;
    setActionError(null);
    setNeutralPending(true);
    try {
      await updateMatchSettings(match.id, { neutral: mode }, gameJwt);
      // 반영은 matches realtime 구독이 해준다.
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "설정 변경 실패");
    } finally {
      setNeutralPending(false);
    }
  }

  // 로비 무대용: ready 상태를 토큰 sub 로. (alive 는 로비에선 전원 true 취급)
  const stagePlayers = players.map((p) => ({ ...p, alive: true }));

  async function leave() {
    if (!gameJwt || !match.id) return;
    setActionError(null);
    setLeavePending(true);
    try {
      await leaveMatch(match.id, gameJwt);
      // Discord Activity의 프록시 iframe에서 location.reload()는 SDK 컨텍스트를
      // 잃어 로비로 못 돌아간다. 풀 리로드 대신 앱 상태만 랜딩으로 되돌린다.
      await onLeave();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "나가기 실패");
      setLeavePending(false);
    }
  }

  async function addAi(count: number) {
    if (!gameJwt || !match.id || aiPending || aiRemoving || !canInviteAi) return;
    setActionError(null);
    setAiPending(true);
    try {
      await inviteAi(match.id, gameJwt, count);
      // 반영은 match_players realtime 구독이 해준다.
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "용병 영입 실패");
    } finally {
      setAiPending(false);
    }
  }

  async function dropAi(userId: string) {
    if (!gameJwt || !match.id || aiRemoving || aiPending || !isHost) return;
    setActionError(null);
    setAiRemoving(userId);
    try {
      await removeAi(match.id, userId, gameJwt);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "AI 내보내기 실패");
    } finally {
      setAiRemoving(null);
    }
  }

  async function dropAllAi() {
    if (!gameJwt || !match.id || aiRemoving || aiPending || !isHost) return;
    setActionError(null);
    setAiRemoving("all");
    try { await removeAllAi(match.id, gameJwt); }
    catch (err) { setActionError(err instanceof Error ? err.message : "용병 내보내기 실패"); }
    finally { setAiRemoving(null); }
  }

  async function doKick(userId: string) {
    if (!gameJwt || !match.id) return;
    if (confirmKick !== userId) {
      setConfirmKick(userId);
      return;
    }
    setActionError(null);
    setKickPending(userId);
    try {
      await kickPlayer(match.id, userId, gameJwt);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "강퇴 실패");
    } finally {
      setKickPending(null);
      setConfirmKick(null);
    }
  }

  const sheetContent = (
    <>
      <div>
        <p className="text-sm text-white/45">{minPlayers}명부터 시작할 수 있어요.</p>
      </div>

      {isHost ? (
        <div className="rounded-md border border-white/10 bg-black/20 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs uppercase tracking-widest text-white/35">AI 용병</span>
            <span className="text-xs text-white/40">{aiPlayers.length}명</span>
          </div>
          <p className="mt-1 text-xs leading-5 text-white/40">
            혼자서는 최대 11명, 사람 둘 이상이면 최대 3명의 용병을 데려올 수 있어요.
          </p>
          {aiPlayers.length > 0 ? (
            <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-1">
              {aiPlayers.map((p) => (
                <div key={p.userId} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate text-white/75">{p.displayName}</span>
                  <button
                    type="button"
                    disabled={!gameJwt || aiRemoving !== null || aiPending}
                    aria-label={`${p.displayName} 내보내기`}
                    onClick={() => dropAi(p.userId)}
                    className="rounded-sm border border-white/15 px-2 py-0.5 text-xs text-white/55 transition-colors hover:bg-white/8 disabled:opacity-40"
                  >
                    {aiRemoving === p.userId ? "..." : "내보내기"}
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            disabled={!gameJwt || !canInviteAi || aiPending || aiRemoving !== null}
            onClick={() => addAi(openSeats)}
            className="mt-2 w-full rounded-md border border-indigo-300/25 bg-indigo-400/10 px-3 py-2 text-sm text-indigo-100 transition-colors hover:bg-indigo-400/15 disabled:opacity-40"
          >
            {aiPending ? "데려오는 중..." : openSeats === 0 ? "더 영입할 수 없어요" : `빈자리 모두 채우기 (${openSeats}명)`}
          </button>
          <div className="mt-1.5 flex gap-1.5">
            <button type="button" disabled={!gameJwt || !canInviteAi || aiPending || aiRemoving !== null} onClick={() => addAi(1)} className="flex-1 rounded-md border border-white/15 px-3 py-1.5 text-xs text-white/60 disabled:opacity-40">한 명만 데려오기</button>
            {aiPlayers.length > 1 ? <button type="button" disabled={!gameJwt || aiPending || aiRemoving !== null} onClick={dropAllAi} className="flex-1 rounded-md border border-white/15 px-3 py-1.5 text-xs text-white/60 disabled:opacity-40">{aiRemoving === "all" ? "내보내는 중..." : "모두 내보내기"}</button> : null}
          </div>
        </div>
      ) : null}

      {composition ? (
        <div className="rounded-md border border-white/10 bg-black/20 p-3">
          <div className="text-xs uppercase tracking-widest text-white/35">이번 판 구성</div>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span className="text-rose-300">악마팀 {composition.demons}</span>
            <span className="text-white/20">·</span>
            <span className="text-amber-200">
              천사팀 {composition.angels}
              {composition.neutral === "unknown" ? "~" + (composition.angels - 1) : ""}
            </span>
            {composition.neutral !== "none" ? (
              <>
                <span className="text-white/20">·</span>
                <span className="text-violet-300">
                  {composition.neutral === "one" ? "중립 1" : "중립 ?"}
                </span>
              </>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-white/35">
            악마 변종 1 + 조력자 1 / 천사는 풀에서 추첨
            {composition.neutral === "unknown" ? " / 중립은 나올 수도, 안 나올 수도" : ""}
          </p>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        className="flex w-full items-center justify-between rounded-md border border-white/10 bg-black/20 px-3 py-2.5 text-sm text-white/70 transition-colors hover:bg-white/6"
      >
        <span>설정 · 규칙 · 도감</span>
        <span aria-hidden="true" className="text-white/40">⚙</span>
      </button>
    </>
  );

  // 톱니 창 — 설정(중립)·규칙·직업·참가자 관리. 본문에서 빼낸 무거운 묶음.
  const settingsContent = (
    <>
      <div className="rounded-md border border-white/10 bg-black/20 p-3">
        <div className="text-xs uppercase tracking-widest text-white/35">게임 설정</div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <span className="text-sm text-white/75">중립 등장</span>
          {isHost ? (
            <div role="group" aria-label="중립 등장 설정" className="flex gap-1">
              {(
                [
                  { mode: "auto", label: "자동" },
                  { mode: "on", label: "등장" },
                  { mode: "off", label: "제외" },
                ] as const
              ).map(({ mode, label }) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!gameJwt || neutralPending || dialoguePending || (mode !== "auto" && !neutralEligible)}
                  aria-pressed={neutralMode === mode}
                  onClick={() => setNeutral(mode)}
                  className={`rounded border px-2 py-0.5 text-xs transition-colors disabled:opacity-40 ${
                    neutralMode === mode
                      ? "border-violet-300/40 bg-violet-400/15 text-violet-200"
                      : "border-white/15 text-white/55 hover:bg-white/8"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <span className="rounded-sm border border-white/15 px-2 py-0.5 text-xs text-white/55">
              {neutralMode === "auto" ? "자동" : neutralMode === "on" ? "등장" : "제외"}
            </span>
          )}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-white/35">
          {neutralEligible
            ? "자동: 중립(파스아)이 나올지 아무도 모릅니다. 방장은 강제로 켜거나 끌 수 있어요."
            : `중립은 ${minPlayers}인부터 등장할 수 있어요. 그 전까지는 자동(미등장)입니다.`}
        </p>
      </div>

      <div className="rounded-md border border-white/10 bg-black/20 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-white/75">AI 용병 대화</span>
          {isHost ? (
            <button type="button" role="switch" aria-label="AI 용병 대화" aria-checked={aiDialogue}
              disabled={!gameJwt || dialoguePending || neutralPending}
              onClick={() => setDialogue(!aiDialogue)}
              className="rounded border border-white/15 px-3 py-1 text-xs text-white/75 disabled:opacity-40">
              {dialoguePending ? "변경 중…" : aiDialogue ? "켜짐" : "꺼짐"}
            </button>
          ) : <span className="text-xs text-white/55">{aiDialogue ? "켜짐" : "꺼짐"}</span>}
        </div>
        <p className="mt-1.5 text-xs leading-5 text-white/35">용병의 공개 토론과 최후 반론을 켜거나 끕니다. 외부 AI에 대화를 전송하지 않으며, 투표·밤 행동은 계속합니다.</p>
      </div>

      <PaceSettings
        matchId={match.id}
        settings={match.settings}
        isHost={!!isHost}
        gameJwt={gameJwt}
        onError={setActionError}
      />

      <div className="rounded-md border border-white/10 bg-black/20 p-3">
        <div className="text-xs uppercase tracking-widest text-white/35">규칙 요약</div>
        <ul className="mt-2 space-y-1 text-xs leading-5 text-white/55">
          <li>· 밤: 악마는 처치, 능력자는 각자 밤 능력 사용</li>
          <li>· 아침: 토론 후 투표로 한 명을 지목·처형</li>
          <li>· 천사 승리: 악마를 모두 찾아 제거</li>
          <li>· 악마 승리: 악마 수가 천사 수 이상</li>
        </ul>
      </div>

      {/* 도감 — 재사용 컴포넌트(RoleCodex, manifest 단일 출처). 인게임 프로필과 동일체. */}
      <RoleCodex />

      {isHost && nonHost.length > 0 ? (
        <div className="rounded-md border border-white/10 bg-black/20 p-3">
          <div className="text-xs uppercase tracking-widest text-white/35">참가자 관리</div>
          <div className="mt-2 space-y-1.5">
            {nonHost.map((player) => (
              <div key={player.userId} className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate text-white/75">{player.displayName}</span>
                <button
                  type="button"
                  disabled={!gameJwt || kickPending === player.userId}
                  onClick={() => doKick(player.userId)}
                  className="rounded-sm border border-rose-400/30 px-2 py-0.5 text-xs text-rose-300 transition-colors hover:bg-rose-500/10 disabled:opacity-40"
                >
                  {kickPending === player.userId ? "..." : confirmKick === player.userId ? "확인?" : "강퇴"}
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );

  // 무대 토큰 보조 라벨 — 캡션 목록을 대체한다 (정보가 캐릭터 발밑에 선다).
  const stageSub = (p: PlayerSummary, isMe: boolean): React.ReactNode => {
    if (p.isAi) return "AI 용병";
    const role = p.isHost ? "방장" : p.ready ? "준비" : "대기";
    return isMe ? `나 · ${role}` : role;
  };

  const compositionLabel = composition
    ? `악마 ${composition.demons} · 천사 ${composition.angels}${
        composition.neutral === "one" ? " · 중립 1" : composition.neutral === "unknown" ? " · 중립 ?" : ""
      }`
    : `${minPlayers}명 모이면 공개`;

  const mainPanel = (
    <section className="flex min-w-0 flex-col">
      {/* 헤더 배너 — 인게임 공표 배너와 같은 문법 */}
      <div className="rounded-2xl border border-white/10 border-t-white/20 bg-[#15131e]/90 p-5 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.18em] text-white/35">Gomdori Mafia</p>
            <h1 className="mt-1 text-2xl font-semibold text-white">로비</h1>
          </div>
          <div className="flex items-center gap-2">
            <div className="rounded-md border border-emerald-300/20 bg-emerald-300/10 px-3 py-1 text-xs text-emerald-100">
              대기 중
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="설정 · 규칙 · 도감 열기"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/12 text-white/55 transition-colors hover:bg-white/8 hover:text-white"
            >
              <span aria-hidden="true">⚙</span>
            </button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-x-5 gap-y-2">
          <Stat label="참가" value={`${total} / ${match.maxPlayers}`} />
          <StatDivider />
          <Stat label="준비" value={`${readyCount} / ${nonHost.length}`} />
          <StatDivider />
          <Stat label="방장" value={hostLabel} />
          <StatDivider />
          <Stat
            label="중립"
            value={neutralMode === "auto" ? "자동" : neutralMode === "on" ? "등장" : "제외"}
          />
        </div>
        <p className="mt-3 flex items-baseline gap-2 text-sm text-white/55">
          <span className="text-[0.625rem] font-medium uppercase tracking-[0.14em] text-white/30">구성</span>
          <span className="truncate">{compositionLabel}</span>
        </p>
      </div>

      {/* 무대 — 모인 사람들이 아바타로 배회한다 (Feign 최소구조) */}
      <div className="py-4">
        {total === 0 ? (
          <div className="rounded-md border border-white/10 px-3 py-6 text-center text-sm text-white/40">
            참가자를 불러오는 중입니다.
          </div>
        ) : (
          <GameStage
            players={stagePlayers}
            myUserId={myPlayer?.userId}
            mood="dark"
            roam
            chrome={false}
            subFor={stageSub}
          />
        )}
      </div>

      {/* 액션 — 무대 아래 중앙 */}
      <div className="mx-auto w-full max-w-sm">
        {isHost ? (
          <ul className="mb-4 space-y-1.5 text-sm" aria-label="시작 조건">
            <Requirement met={enoughPlayers} label={`${minPlayers}명 이상 (${total}/${minPlayers})`} />
            <Requirement met={notTooMany} label={`${maxPlayers}명 이하`} />
            <Requirement met={everyoneReady} label={`참가자 전원 준비 (${readyCount}/${nonHost.length})`} />
          </ul>
        ) : null}

        {!isHost ? (
          <Button
            type="button"
            variant="primary"
            disabled={!gameJwt || !myPlayer || readyPending}
            onClick={async () => {
              if (!gameJwt || !myPlayer || !match.id) return;
              setReadyPending(true);
              try {
                await setReady(match.id, !myPlayer.ready, gameJwt);
              } finally {
                setReadyPending(false);
              }
            }}
            className="mb-3 w-full"
          >
            {myPlayer?.ready ? "준비 해제" : "준비 완료"}
          </Button>
        ) : (
          <Button
            type="button"
            variant="amber"
            disabled={!gameJwt || !myPlayer || startPending || !canStart}
            onClick={async () => {
              if (!gameJwt || !myPlayer || !match.id) return;
              setActionError(null);
              setStartPending(true);
              try {
                await startMatch(match.id, gameJwt);
              } catch (err) {
                setActionError(err instanceof Error ? err.message : "시작 실패");
                setStartPending(false);
              }
            }}
            className="mb-3 w-full"
          >
            {startPending ? "시작하는 중..." : canStart ? "게임 시작" : "시작 조건 미충족"}
          </Button>
        )}

        <button
          type="button"
          onClick={leave}
          disabled={leavePending}
          className="w-full rounded-md border border-white/15 bg-white/4 px-3 py-2 text-sm text-white/60 transition-colors hover:bg-white/8 disabled:opacity-40"
        >
          {leavePending ? "..." : "나가기"}
        </button>

        {actionError ? (
          <p role="alert" className="mt-3 text-sm text-rose-300">{actionError}</p>
        ) : null}
      </div>
    </section>
  );

  // 모바일: 세로 단일 흐름 + 하단 시트 / 데스크톱: 무대 + 우측 패널 — 별도 구조.
  // 로비엔 StatusDock 이 없으므로(GameFrame) 시트 peek 은 화면 바닥(edge)에 붙는다.
  if (layout === "mobile") {
    return (
      <div className="flex w-full max-w-xl flex-col py-4 pb-20">
        {mainPanel}
        <BottomSheet title="친구 부르기" peek="edge">{sheetContent}</BottomSheet>
        <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title="설정 · 규칙 · 도감">
          {settingsContent}
        </SettingsSheet>
      </div>
    );
  }

  return (
    <div className="grid w-full max-w-6xl grid-cols-[1.6fr_0.9fr] items-start gap-5 py-5 pb-10">
      {mainPanel}
      <BottomSheet title="친구 부르기" peek="edge">{sheetContent}</BottomSheet>
      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title="설정 · 규칙 · 도감">
        {settingsContent}
      </SettingsSheet>
    </div>
  );
}
