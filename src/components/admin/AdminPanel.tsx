"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import Image from "next/image";
import type { BotSettingsView } from "@/config/bot-settings";
import { errorText, fetchJson } from "./admin-api";
import { BotSettings } from "./BotSettings";

type Me = {
  configured: boolean;
  missing: string[];
  inviteUrl?: string;
  sessionStoreUnavailable?: boolean;
  user: { id: string; username: string; globalName: string | null; avatarUrl: string | null } | null;
};

type GuildSummary = {
  id: string;
  name: string;
  iconUrl: string | null;
  via: "owner" | "administrator" | "manage_guild";
  botPresent: boolean | null;
  inviteUrl: string;
};

const VIA_LABEL = { owner: "서버장", administrator: "관리자", manage_guild: "서버 관리" } as const;
const LOGIN_ERROR: Record<string, string> = {
  denied: "Discord 로그인이 취소됐어요.",
  invalid_issuer: "로그인 응답을 확인하지 못했어요. 다시 시도해 주세요.",
  exchange_failed: "로그인을 마치지 못했어요. 다시 시도해 주세요.",
  not_configured: "관리 패널이 아직 준비되지 않았어요.",
  auth_payload_too_large: "로그인 정보가 저장 한도를 넘었어요. 관리자에게 문의해 주세요.",
  auth_store_unavailable: "로그인을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.",
  login_busy: "지금 로그인이 몰려 있어요. 5분쯤 뒤에 다시 시도해 주세요.",
  too_many_sessions: "이 계정으로 이미 두 곳에서 로그인했어요. 한 곳에서 로그아웃하거나 30분 뒤에 다시 시도해 주세요.",
  server_check_failed: "관리하는 서버에 Muel이 있는지 확인하지 못했어요. 잠시 후 다시 시도해 주세요.",
};

const primary = "inline-flex min-h-11 items-center justify-center rounded-full bg-ink px-6 text-sm font-semibold text-white transition hover:bg-ink/80";
const secondary = "inline-flex min-h-11 items-center justify-center rounded-full border border-ink/25 px-5 text-sm font-semibold text-ink transition hover:border-ink/60 disabled:opacity-50";
const loginHref = (serverId?: string) =>
  `/api/muel/admin/auth/login${serverId ? `?returnTo=${encodeURIComponent(`/admin?server=${serverId}`)}` : ""}`;

export function AdminPanel() {
  const [me, setMe] = useState<Me | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<BotSettingsView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const error = searchParams.get("error");
  const [requestedServer] = useState(() => searchParams.get("server"));
  const latest = useRef(0);

  const openGuild = useCallback(async (guildId: string) => {
    const request = ++latest.current;
    setSelected(guildId);
    setView(null);
    setProblem(null);
    window.history.replaceState(null, "", `/admin?server=${guildId}`);
    const result = await fetchJson<BotSettingsView>(`/api/admin/guilds/${guildId}/bot-settings`);
    if (request !== latest.current) return; // a newer selection won
    if (result.status === 200 && result.data) setView(result.data);
    else setProblem(errorText(result, "서버 설정을 불러오지 못했어요. 잠시 후 다시 시도해 주세요."));
  }, []);

  const loadGuilds = useCallback(async (): Promise<GuildSummary[] | null> => {
    setChecking(true);
    const result = await fetchJson<{ guilds: GuildSummary[] }>("/api/admin/guilds");
    setChecking(false);
    if (result.status === 200 && result.data) {
      setProblem(null);
      setGuilds(result.data.guilds);
      return result.data.guilds;
    }
    // A failed fetch is not "no servers": keep whatever was on screen.
    setProblem(errorText(result, "서버 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요."));
    return null;
  }, []);

  useEffect(() => {
    void (async () => {
      const result = await fetchJson<Me>("/api/admin/me");
      if (result.status !== 200 || !result.data) {
        // Not "not set up" and not "signed out": we simply do not know yet.
        setProblem(errorText(result, "로그인 상태를 확인하지 못했어요. 잠시 후 새로고침해 주세요."));
        return;
      }
      setMe(result.data);
      if (!result.data.user) return;
      const list = await loadGuilds();
      const open = list?.filter((guild) => guild.botPresent !== false) ?? [];
      const wanted = open.find((guild) => guild.id === requestedServer) ?? (open.length === 1 ? open[0] : undefined);
      if (wanted) void openGuild(wanted.id);
    })();
  }, [loadGuilds, openGuild, requestedServer]);

  const logout = useCallback(async () => {
    const result = await fetchJson("/api/muel/admin/auth/logout", { method: "POST" });
    if (result.status !== 200) {
      // The session may still be valid, so do not pretend it is gone.
      setProblem("로그아웃을 마치지 못했어요. 다시 시도해 주세요.");
      return;
    }
    latest.current++;
    window.history.replaceState(null, "", "/admin");
    setProblem(null);
    setView(null);
    setSelected(null);
    setGuilds(null);
    setMe((prev) => (prev ? { ...prev, user: null } : prev));
  }, []);

  if (!me) return <Shell>{problem ? <Alert>{problem}</Alert> : <p className="text-ink/65">불러오는 중…</p>}</Shell>;

  if (!me.configured) {
    return (
      <Shell>
        <h1 className="text-3xl font-bold">Muel 관리 패널</h1>
        <p className="mt-3 max-w-xl leading-relaxed text-ink/70">아직 준비 중이라 로그인할 수 없어요.</p>
        {me.missing.length > 0 && (
          <p className="mt-4 text-sm text-ink/65">운영자가 채울 항목: <span className="font-mono">{me.missing.join(", ")}</span></p>
        )}
      </Shell>
    );
  }

  if (!me.user && error === "no_muel_server") {
    return (
      <Shell>
        <h1 className="text-3xl font-bold">먼저 Muel을 초대해 주세요</h1>
        <p className="mt-3 max-w-xl leading-relaxed text-ink/70">
          관리하는 서버 중에 Muel이 있는 곳이 없어요. 서버에 초대한 뒤 다시 로그인하면 여기서 설정할 수 있어요.
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          <a href={me.inviteUrl} target="_blank" rel="noreferrer" className={primary}>Muel 초대하기</a>
          <a href={loginHref()} className={secondary}>초대했어요, 다시 로그인</a>
        </div>
        <p className="mt-5 max-w-xl text-sm leading-relaxed text-ink/65">로그인 정보는 저장하지 않았어요.</p>
      </Shell>
    );
  }

  if (!me.user) {
    return (
      <Shell>
        <h1 className="text-3xl font-bold">Muel 관리 패널</h1>
        <p className="mt-3 max-w-xl leading-relaxed text-ink/70">
          Discord로 로그인하면 관리하는 서버의 편집 가능한 환영 인사와 오늘의 질문 설정을 확인할 수 있어요. 반복 공지 웹 편집은 별도로 준비하며 서버 화면에서 이용 가능 여부를 안내해요.
        </p>
        {(error || me.sessionStoreUnavailable) && (
          <Alert>{error ? LOGIN_ERROR[error] ?? "로그인하지 못했어요. 다시 시도해 주세요." : LOGIN_ERROR.auth_store_unavailable}</Alert>
        )}
        <a href={loginHref(requestedServer ?? undefined)} className={`mt-7 ${primary}`}>Discord로 로그인</a>
        <p className="mt-5 max-w-xl text-sm leading-relaxed text-ink/65">
          서버장이나 관리자, 서버 관리 권한이 있는 분만 쓸 수 있어요. Discord에는 내 프로필과 서버 목록만 요청하고, 로그인은 30분 뒤에 끝나요.
        </p>
      </Shell>
    );
  }

  const manageable = guilds?.filter((guild) => guild.botPresent !== false) ?? [];
  const invitable = guilds?.filter((guild) => guild.botPresent === false) ?? [];

  return (
    <Shell wide>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          {me.user.avatarUrl && <Image src={me.user.avatarUrl} alt="" width={40} height={40} className="rounded-full" />}
          <div className="min-w-0">
            <h1 className="text-2xl font-bold">Muel 관리 패널</h1>
            <p className="truncate text-sm text-ink/65">{me.user.globalName ?? me.user.username}</p>
          </div>
        </div>
        <button type="button" onClick={logout} className={secondary}>로그아웃</button>
      </header>

      {problem && (
        <Alert>
          {problem}{" "}
          {problem.includes("다시 로그인") && <a href={loginHref(selected ?? undefined)} className="font-semibold underline">로그인</a>}
        </Alert>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
        <nav aria-label="서버" className="lg:sticky lg:top-8">
          <h2 className="text-sm font-semibold text-ink/65">서버</h2>
          {guilds === null ? (
            !problem && <p className="mt-3 text-sm text-ink/65">서버 목록을 불러오는 중…</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {manageable.map((guild) => (
                <li key={guild.id}>
                  <button
                    type="button"
                    onClick={() => void openGuild(guild.id)}
                    aria-current={selected === guild.id ? "true" : undefined}
                    className={`flex w-full items-center gap-3 rounded-2xl border bg-white px-3 py-2.5 text-left transition hover:border-ink/40 ${selected === guild.id ? "border-ink" : "border-ink/10"}`}
                  >
                    <GuildIcon guild={guild} />
                    <GuildName guild={guild} />
                  </button>
                </li>
              ))}
              {manageable.length === 0 && <li className="text-sm leading-relaxed text-ink/65">Muel이 있는 서버가 없어요.</li>}
            </ul>
          )}

          {invitable.length > 0 && (
            <details className="mt-6" open={manageable.length === 0}>
              <summary className="cursor-pointer text-sm font-semibold text-ink/65">Muel이 없는 서버 {invitable.length}곳</summary>
              <ul className="mt-3 space-y-2">
                {invitable.map((guild) => (
                  <li key={guild.id} className="flex items-center gap-3 rounded-2xl border border-dashed border-ink/20 px-3 py-2.5">
                    <GuildIcon guild={guild} />
                    <GuildName guild={guild} />
                    <a
                      href={guild.inviteUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${guild.name}에 Muel 초대하기`}
                      className="ml-auto shrink-0 rounded-full bg-[#a2e61d] px-3.5 py-2 text-sm font-semibold text-ink transition hover:bg-[#8fce14]"
                    >
                      초대
                    </a>
                  </li>
                ))}
              </ul>
              <button type="button" disabled={checking} onClick={() => void loadGuilds()} className={`mt-3 w-full ${secondary}`}>
                {checking ? "확인하는 중…" : "초대했어요, 다시 확인"}
              </button>
            </details>
          )}
        </nav>

        <div className="min-w-0">
          {view ? (
            <BotSettings key={view.guild.id} initial={view} loginHref={loginHref(view.guild.id)} />
          ) : selected && !problem ? (
            <p className="text-ink/65">설정을 불러오는 중…</p>
          ) : !selected && manageable.length > 0 ? (
            <p className="text-ink/65">설정할 서버를 골라 주세요.</p>
          ) : null}
        </div>
      </div>
    </Shell>
  );
}

function GuildIcon({ guild }: { guild: GuildSummary }) {
  return guild.iconUrl ? (
    <Image src={guild.iconUrl} alt="" width={36} height={36} className="shrink-0 rounded-full" />
  ) : (
    <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#a2e61d]/40 font-bold">
      {[...guild.name][0]}
    </span>
  );
}

function GuildName({ guild }: { guild: GuildSummary }) {
  return (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{guild.name}</span>
      <span className="block text-xs text-ink/65">{VIA_LABEL[guild.via]}{guild.botPresent === null && " · 설치 확인 안 됨"}</span>
    </span>
  );
}

function Alert({ children }: { children: React.ReactNode }) {
  return <p role="alert" className="mt-5 max-w-2xl rounded-xl bg-[#ff9b82]/25 px-4 py-3 text-sm leading-relaxed">{children}</p>;
}

function Shell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <main className={`mx-auto min-h-screen px-5 py-10 text-ink sm:px-8 sm:py-14 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
      {children}
    </main>
  );
}
