"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { noteServerTime, overdueRefetchDelayMs, resetServerTime, serverOffsetMs } from "@/lib/game/phase-clock";
import type { MatchSummary, PlayerSummary } from "@/lib/game/api";
import { clearGameSupabase, getGameSupabase } from "@/lib/game/client";

export type MatchEvent = {
  id: string;
  event_type: string;
  created_at: string;
  phase_id?: string;
  payload?: Record<string, unknown>;
};

export type MatchPhase = {
  phaseType: string;
  phaseNumber: number;
  expectedEndedAt: string | null;
  endedAt: string | null;
};

type Options = {
  gameJwt: string | null;
  matchId: string | null;
  live: boolean;
  setMatch: Dispatch<SetStateAction<MatchSummary | null>>;
};

export function useMatchRealtime({ gameJwt, matchId, live, setMatch }: Options) {
  const [players, setPlayers] = useState<PlayerSummary[]>([]);
  const [events, setEvents] = useState<MatchEvent[]>([]);
  const [currentPhase, setCurrentPhase] = useState<MatchPhase | null>(null);

  const refreshAllRef = useRef<(() => Promise<unknown>) | null>(null);

  // Scope local state to the active match before rendering the new match.
  const [previousMatchId, setPreviousMatchId] = useState(matchId);
  if (previousMatchId !== matchId) {
    setPreviousMatchId(matchId);
    setPlayers([]);
    setEvents([]);
    setCurrentPhase(null);
  }

  useEffect(() => {
    if (!gameJwt || !matchId) return;

    let cancelled = false;
    resetServerTime();
    const supabase = getGameSupabase(gameJwt);

    async function refreshPlayers() {
      const { data, error } = await supabase
        .schema("mafia")
        .from("match_players_visible")
        .select("*")
        .eq("match_id", matchId)
        .order("joined_at", { ascending: true });
      if (!cancelled && !error) {
        setPlayers((data ?? []).map(mapPlayerRow));
      }
    }

    async function refreshMatch() {
      const { data, error } = await supabase
        .schema("mafia")
        .from("matches")
        .select("*")
        .eq("id", matchId)
        .maybeSingle();
      if (!cancelled && !error && data) {
        setMatch(mapMatchRow(data));
      }
    }

    let bufferedEvents: Map<string, MatchEvent> | null = null;
    async function refreshEvents() {
      bufferedEvents = new Map();
      const { data, error } = await supabase
        .schema("mafia")
        .from("match_events")
        .select("*")
        .eq("match_id", matchId)
        .order("created_at", { ascending: false })
        .limit(20);
      const pending = bufferedEvents;
      bufferedEvents = null;
      if (!cancelled && !error) {
        const merged = new Map(((data ?? []) as MatchEvent[]).map((row) => [row.id, row]));
        for (const row of pending?.values() ?? []) merged.set(row.id, row);
        setEvents([...merged.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 20));
      }
    }

    let phaseRequest = 0;
    async function refreshPhase() {
      const request = ++phaseRequest;
      const { data, error } = await supabase
        .schema("mafia")
        .from("match_phases")
        .select("*")
        .eq("match_id", matchId)
        .is("ended_at", null)
        .order("phase_number", { ascending: false })
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!cancelled && request === phaseRequest && !error && data) {
        setCurrentPhase({
          phaseType: String(data.phase_type),
          phaseNumber: Number(data.phase_number),
          expectedEndedAt:
            typeof data.expected_ended_at === "string" ? data.expected_ended_at : null,
          endedAt: typeof data.ended_at === "string" ? data.ended_at : null,
        });
      }
      // A temporarily absent open phase means server aggregation is in progress.
    }

    // Serialize each read independently; changes arriving mid-flight force a trailing read.
    // A transient rejection neither escapes the realtime callback nor disables future refreshes.
    const coalesced = (read: () => Promise<void>) => {
      let running: Promise<void> | null = null;
      let dirty = false;
      return () => {
        dirty = true;
        if (!running) running = (async () => {
          try {
            while (dirty && !cancelled) {
              dirty = false;
              try { await read(); } catch { /* Next event or overdue poll retries. */ }
            }
          } finally { running = null; }
        })();
        return running;
      };
    };
    const readMatch = coalesced(refreshMatch);
    const readPlayers = coalesced(refreshPlayers);
    const readEvents = coalesced(refreshEvents);
    const readPhase = coalesced(refreshPhase);
    const refreshAll = () => Promise.all([readMatch(), readPlayers(), readEvents(), readPhase()]);
    refreshAllRef.current = refreshAll;

    const channel = supabase
      .channel(`mafia-match-${matchId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "mafia", table: "matches", filter: `id=eq.${matchId}` },
        (payload) => {
          if (cancelled) return;
          noteServerTime(payload.commit_timestamp);
          if (!cancelled) void Promise.all([readMatch(), readPhase()]);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "mafia",
          table: "match_players",
          filter: `match_id=eq.${matchId}`,
        },
        () => {
          if (!cancelled) void readPlayers();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "mafia",
          table: "match_events",
          filter: `match_id=eq.${matchId}`,
        },
        (payload) => {
          noteServerTime(payload.commit_timestamp);
          const row = payload.new as MatchEvent;
          bufferedEvents?.set(row.id, row);
          setEvents((current) => current.some((e) => e.id === row.id) ? current : [row, ...current].slice(0, 20));
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "mafia",
          table: "match_phases",
          filter: `match_id=eq.${matchId}`,
        },
        (payload) => {
          noteServerTime(payload.commit_timestamp);
          if (!cancelled) void readPhase();
        },
      )
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          void refreshAll();
        }
      });

    const catchUp = () => {
      if (document.visibilityState === "visible") void refreshAll();
    };
    document.addEventListener("visibilitychange", catchUp);
    window.addEventListener("online", catchUp);
    // A quiet Realtime connection must not leave lobby/player state stale. Also bridges
    // staged publication changes; visible-view reads remain the only source of player rows.
    const playerPoll = setInterval(() => {
      if (document.visibilityState === "visible") void readPlayers();
    }, 15_000);
    void refreshAll();

    return () => {
      cancelled = true;
      resetServerTime();
      refreshAllRef.current = null;
      document.removeEventListener("visibilitychange", catchUp);
      window.removeEventListener("online", catchUp);
      clearInterval(playerPoll);
      void supabase.removeChannel(channel);
      clearGameSupabase();
    };
  }, [gameJwt, matchId, setMatch]);

  const expectedEndedAt = currentPhase?.expectedEndedAt ?? null;
  useEffect(() => {
    const target = expectedEndedAt ? Date.parse(expectedEndedAt) : NaN;
    if (!live || !matchId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let attempt = 0;
    const schedule = (delay: number) => {
      timer = setTimeout(async () => {
        try { await refreshAllRef.current?.(); } catch {
          // A transient read failure must not stop later catch-up attempts.
        } finally {
          if (!cancelled) schedule(overdueRefetchDelayMs(++attempt));
        }
      }, delay);
    };
    schedule((Number.isFinite(target) ? Math.max(0, target - (Date.now() + serverOffsetMs())) : 0) + overdueRefetchDelayMs(0));
    return () => { cancelled = true; clearTimeout(timer); };
  }, [matchId, expectedEndedAt, live]);

  return { players, events, currentPhase };
}

function mapMatchRow(row: Record<string, unknown>): MatchSummary {
  return {
    id: String(row.id),
    status: String(row.status),
    hostUserId: typeof row.host_user_id === "string" ? row.host_user_id : null,
    contextType: String(row.context_type),
    contextId: typeof row.context_id === "string" ? row.context_id : null,
    maxPlayers: Number(row.max_players),
    winner: typeof row.winner === "string" ? row.winner : null,
    createdAt: String(row.created_at),
    startedAt: typeof row.started_at === "string" ? row.started_at : null,
    endedAt: typeof row.ended_at === "string" ? row.ended_at : null,
    settings:
      row.settings && typeof row.settings === "object" && !Array.isArray(row.settings)
        ? (row.settings as Record<string, unknown>)
        : {},
    tableLabel: typeof row.table_label === "string" ? row.table_label : "",
    engineState:
      row.engine_state && typeof row.engine_state === "object" && !Array.isArray(row.engine_state)
        ? (row.engine_state as Record<string, unknown>)
        : null,
  };
}

function mapPlayerRow(row: Record<string, unknown>): PlayerSummary {
  return {
    matchId: String(row.match_id),
    userId: String(row.user_id),
    displayName: String(row.display_name),
    avatarUrl: typeof row.avatar_url === "string" ? row.avatar_url : null,
    alive: Boolean(row.alive),
    ready: Boolean(row.ready),
    isHost: Boolean(row.is_host),
    joinedAt: String(row.joined_at),
    lastSeenAt: typeof row.last_seen_at === "string" ? row.last_seen_at : null,
    role: typeof row.role === "string" ? row.role : null,
    faction: typeof row.faction === "string" ? row.faction : null,
    circleChat: row.circle_chat === true,
    isAi: row.is_ai === true,
    targetBonus: typeof row.target_bonus === "number" ? row.target_bonus : 0,
    dayTargetBonus: typeof row.day_target_bonus === "number" ? row.day_target_bonus : 0,
  };
}
