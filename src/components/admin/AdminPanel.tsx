"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import {
  CHANNEL_TYPES,
  CHANNEL_TYPE_MODULE,
  CHANNEL_TYPE_SETTING,
  SettingDefinition,
  SettingScope,
  SettingValue,
  StoredSetting,
  adminModules,
  resolveSetting,
} from "@/config/admin-modules";

type Me = {
  configured: boolean;
  missing: string[];
  botTokenConfigured?: boolean;
  user: { id: string; username: string; globalName: string | null; avatarUrl: string | null } | null;
};

type GuildSummary = {
  id: string;
  name: string;
  iconUrl: string | null;
  via: "owner" | "administrator" | "manage_guild";
  botPresent: boolean | null;
};

type GuildDetail = {
  guild: { id: string; name: string; iconUrl: string | null; via: GuildSummary["via"] };
  bot: {
    status: "not_configured" | "bot_absent" | "unavailable" | "verified";
    memberRoleIds: string[];
    channelsKnown: boolean;
  };
  channels: { id: string; name: string; type: number; parentId: string | null; position: number }[];
  settingsStore: "ready" | "unavailable";
  settings: StoredSetting[];
};

const VIA_LABEL = { owner: "서버장", administrator: "관리자", manage_guild: "서버 관리" } as const;
const SCOPE_LABEL: Record<SettingScope, string> = { guild: "서버", channel: "채널", user: "개인" };
const CHANNEL_TYPE_LABEL: Record<number, string> = {
  0: "텍스트", 2: "음성", 4: "카테고리", 5: "공지", 15: "포럼",
};
const ERROR_LABEL: Record<string, string> = {
  denied: "Discord 로그인이 취소됐어요.",
  invalid_state: "로그인 요청이 만료됐어요. 다시 시도해 주세요.",
  invalid_issuer: "로그인 응답을 확인하지 못했어요.",
  exchange_failed: "Discord 인증을 마치지 못했어요. 다시 시도해 주세요.",
  missing_scope: "필요한 권한(서버 목록)을 허용해야 관리 패널을 쓸 수 있어요.",
  not_configured: "관리 패널 설정이 아직 끝나지 않았어요.",
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    return { status: res.status, data: (await res.json().catch(() => null)) as T | null };
  } catch {
    return { status: 0, data: null };
  }
}

export function AdminPanel() {
  const [me, setMe] = useState<Me | null>(null);
  const [guilds, setGuilds] = useState<GuildSummary[] | null>(null);
  const [detail, setDetail] = useState<GuildDetail | null>(null);
  const [layer, setLayer] = useState<SettingScope>("guild");
  const [channelId, setChannelId] = useState<string>("");
  const [manualChannelId, setManualChannelId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const guildRequest = useRef(0);

  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get("error");
    if (error) setLoginError(ERROR_LABEL[error] ?? "로그인에 실패했어요.");
    void (async () => {
      const { data } = await fetchJson<Me>("/api/admin/me");
      setMe(data ?? { configured: false, missing: [], user: null });
      if (data?.user) {
        const list = await fetchJson<{ guilds: GuildSummary[] }>("/api/admin/guilds");
        if (list.status === 200 && list.data) {
          setGuilds(list.data.guilds);
        } else {
          // A failed list fetch is not "no administered guilds".
          setGuilds([]);
          setStatus("서버 목록을 불러오지 못했어요. 새로고침해 다시 시도해 주세요.");
        }
      }
    })();
  }, []);

  const selectGuild = useCallback(async (guildId: string) => {
    const request = ++guildRequest.current;
    setStatus(null);
    setDetail(null);
    setChannelId("");
    const { status: code, data } = await fetchJson<GuildDetail>(`/api/admin/guilds/${guildId}`);
    if (request !== guildRequest.current) return; // a newer selection won
    if (code === 200 && data) {
      setDetail(data);
      const firstText = data.channels.find((c) => c.type === 0 || c.type === 5);
      if (firstText) setChannelId(firstText.id);
    } else {
      setStatus("서버 정보를 불러오지 못했어요. 관리자 권한이 있는지 확인해 주세요.");
    }
  }, []);

  const save = useCallback(
    async (scopeType: SettingScope, scopeId: string | undefined, moduleKey: string, settingKey: string, value: SettingValue | null) => {
      if (!detail) return;
      const saveKey = `${scopeType}:${scopeId ?? ""}:${moduleKey}:${settingKey}`;
      setSaving(saveKey);
      setStatus(null);
      const { status: code, data } = await fetchJson<{ setting?: StoredSetting; warnings?: string[]; error?: string }>(
        `/api/admin/guilds/${detail.guild.id}/settings`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scopeType, scopeId, moduleKey, settingKey, value }),
        },
      );
      setSaving(null);
      if (code !== 200) {
        setStatus(
          data?.error === "settings_store_unavailable"
            ? "설정 저장소가 아직 준비되지 않았어요. 마이그레이션 적용 후 다시 시도해 주세요."
            : "저장하지 못했어요. 잠시 후 다시 시도해 주세요.",
        );
        return;
      }
      const effectiveScopeId =
        scopeType === "guild" ? detail.guild.id : scopeType === "user" ? me?.user?.id : scopeId;
      setDetail((prev) => {
        // The user may have switched guilds while the save was in flight;
        // never merge one guild's row into another guild's detail.
        if (!prev || prev.guild.id !== detail.guild.id) return prev;
        const rest = prev.settings.filter(
          (row) =>
            !(
              row.scopeType === scopeType &&
              row.moduleKey === moduleKey &&
              row.settingKey === settingKey &&
              row.scopeId === effectiveScopeId
            ),
        );
        return { ...prev, settings: data?.setting ? [...rest, data.setting] : rest };
      });
      const warnings = data?.warnings ?? [];
      setStatus(
        warnings.includes("bot_absent")
          ? "저장했어요. 다만 이 서버에 Muel 봇이 없어, 봇이 들어온 뒤에야 적용돼요."
          : warnings.includes("channel_unverified")
            ? "저장했어요. 채널 소속은 봇 토큰이 설정된 뒤에야 검증할 수 있어요."
            : "저장했어요.",
      );
    },
    [detail, me],
  );

  const logout = useCallback(async () => {
    await fetchJson("/api/admin/auth/logout", { method: "POST" });
    window.location.href = "/admin";
  }, []);

  const storedValue = useCallback(
    (scopeType: SettingScope, scopeId: string, moduleKey: string, settingKey: string) =>
      detail?.settings.find(
        (row) => row.scopeType === scopeType && row.scopeId === scopeId && row.moduleKey === moduleKey && row.settingKey === settingKey,
      )?.value,
    [detail],
  );

  const channelTypeOf = useCallback(
    (id: string) => storedValue("channel", id, CHANNEL_TYPE_MODULE, CHANNEL_TYPE_SETTING.key) as string | undefined,
    [storedValue],
  );

  const designations = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const row of detail?.settings ?? []) {
      if (row.moduleKey === CHANNEL_TYPE_MODULE && typeof row.value === "string") {
        map.set(row.value, [...(map.get(row.value) ?? []), row.scopeId]);
      }
    }
    return map;
  }, [detail]);

  if (!me) {
    return <Shell><p className="text-ink/55">불러오는 중…</p></Shell>;
  }

  if (!me.configured) {
    return (
      <Shell>
        <h1 className="text-3xl font-bold text-ink">Muel 관리 패널</h1>
        <p className="mt-3 max-w-xl leading-relaxed text-ink/65">
          아직 설정이 끝나지 않아 로그인을 열 수 없어요. 아래 환경변수를 먼저 채워 주세요.
          값은 이 화면에 표시되지 않습니다.
        </p>
        <ul className="mt-5 space-y-2">
          {me.missing.map((name) => (
            <li key={name} className="rounded-xl border border-ink/10 bg-white px-4 py-3 font-mono text-sm text-ink">{name}</li>
          ))}
        </ul>
        <p className="mt-5 max-w-xl text-sm leading-relaxed text-ink/55">
          Discord Developer Portal에서 Public Client를 켜고, 리디렉션 URI에
          {" "}<span className="font-mono">/api/admin/auth/callback</span> 경로를 등록해야 합니다.
          자세한 순서는 <span className="font-mono">docs/admin-discord-login.md</span>를 보세요.
        </p>
      </Shell>
    );
  }

  if (!me.user) {
    return (
      <Shell>
        <h1 className="text-3xl font-bold text-ink">Muel 관리 패널</h1>
        <p className="mt-3 max-w-xl leading-relaxed text-ink/65">
          Discord로 로그인하면, 서버장·관리자·서버 관리 권한이 있는 서버만 골라
          모듈 설정을 바꿀 수 있어요.
        </p>
        {loginError && <p role="alert" className="mt-4 rounded-xl bg-[#ff9b82]/25 px-4 py-3 text-sm text-ink">{loginError}</p>}
        <a
          href="/api/admin/auth/login"
          className="mt-7 inline-flex h-12 items-center rounded-full bg-ink px-6 text-sm font-semibold text-white transition hover:bg-ink/80"
        >
          Discord로 로그인
        </a>
        <p className="mt-5 max-w-xl text-sm leading-relaxed text-ink/55">
          요청 권한은 <span className="font-mono">identify</span>와 <span className="font-mono">guilds</span>뿐이에요.
          이메일이나 멤버 정보는 받지 않고, 토큰은 브라우저 스크립트에 노출되지 않습니다.
        </p>
      </Shell>
    );
  }

  return (
    <Shell wide>
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-ink">Muel 관리 패널</h1>
          <p className="mt-1 text-sm text-ink/55">
            {me.user.globalName ?? me.user.username} 님으로 로그인했어요.
            {me.botTokenConfigured ? "" : " 봇 토큰이 없어 채널 목록과 봇 존재 여부는 확인할 수 없어요."}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {me.user.avatarUrl && (
            <Image src={me.user.avatarUrl} alt="" width={40} height={40} className="rounded-full" />
          )}
          <button type="button" onClick={logout} className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold text-ink transition hover:border-ink/50">
            로그아웃
          </button>
        </div>
      </header>

      {status && <p role="status" className="mt-5 rounded-xl bg-[#a2e61d]/25 px-4 py-3 text-sm text-ink">{status}</p>}

      <section aria-label="서버 선택" className="mt-8">
        <h2 className="text-sm font-semibold uppercase tracking-widest text-ink/45">서버 선택</h2>
        {guilds === null ? (
          <p className="mt-3 text-ink/55">서버 목록을 불러오는 중…</p>
        ) : guilds.length === 0 ? (
          <p className="mt-3 max-w-xl leading-relaxed text-ink/65">
            관리 권한이 있는 서버가 없어요. 서버장·관리자·서버 관리 권한이 있는 서버만 여기에 나타납니다.
          </p>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {guilds.map((guild) => (
              <button
                key={guild.id}
                type="button"
                onClick={() => void selectGuild(guild.id)}
                aria-pressed={detail?.guild.id === guild.id}
                className={`flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left transition hover:border-ink/40 ${
                  detail?.guild.id === guild.id ? "border-ink" : "border-ink/10"
                }`}
              >
                {guild.iconUrl ? (
                  <Image src={guild.iconUrl} alt="" width={44} height={44} className="rounded-full" />
                ) : (
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#a2e61d]/40 font-bold text-ink">
                    {guild.name.slice(0, 1)}
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-ink">{guild.name}</span>
                  <span className="block text-xs text-ink/50">
                    {VIA_LABEL[guild.via]}
                    {guild.botPresent === true && " · 봇 있음"}
                    {guild.botPresent === false && " · 봇 없음"}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      {detail && (
        <section aria-label="모듈 설정" className="mt-10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-bold text-ink">{detail.guild.name}</h2>
            <div role="tablist" aria-label="설정 층" className="flex rounded-full border border-ink/15 bg-white p-1">
              {(Object.keys(SCOPE_LABEL) as SettingScope[]).map((scope) => (
                <button
                  key={scope}
                  role="tab"
                  aria-selected={layer === scope}
                  type="button"
                  onClick={() => setLayer(scope)}
                  className={`rounded-full px-4 py-1.5 text-sm font-semibold transition ${
                    layer === scope ? "bg-ink text-white" : "text-ink/55 hover:text-ink"
                  }`}
                >
                  {SCOPE_LABEL[scope]}
                </button>
              ))}
            </div>
          </div>

          <p className="mt-2 text-sm text-ink/55">
            {detail.bot.status === "verified" && detail.bot.channelsKnown && "봇이 이 서버에 있고, 역할 기준으로도 관리자 권한을 확인했어요."}
            {detail.bot.status === "verified" && !detail.bot.channelsKnown && "봇과 관리자 권한은 확인했지만 채널 목록을 불러오지 못했어요. 채널 ID를 직접 입력해 지정할 수 있어요."}
            {detail.bot.status === "bot_absent" && "이 서버에 Muel 봇이 없어요. 설정은 미리 저장할 수 있고, 봇이 들어온 뒤 적용돼요."}
            {detail.bot.status === "not_configured" && "봇 토큰이 설정되지 않아 채널 목록 없이 동작해요. 채널 ID를 직접 입력해 지정할 수 있어요."}
            {detail.bot.status === "unavailable" && "봇 상태를 확인하지 못했어요. OAuth 권한 기준으로만 판단합니다."}
            {detail.settingsStore === "unavailable" && " 설정 저장소 마이그레이션이 아직 적용되지 않아 저장은 되지 않아요."}
          </p>

          {layer === "channel" && (
            <div className="mt-6 rounded-2xl border border-ink/10 bg-white p-5">
              <h3 className="font-bold text-ink">채널 타입 지정</h3>
              <p className="mt-1 text-sm text-ink/55">
                채널의 용도를 지정하면 모듈이 타입으로 채널을 찾습니다. 이름으로 추측하지 않아요.
              </p>
              {detail.channels.length > 0 ? (
                <ul className="mt-4 divide-y divide-ink/5">
                  {detail.channels
                    .filter((channel) => channel.type !== 4)
                    .map((channel) => (
                      <li key={channel.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => setChannelId(channel.id)}
                          aria-pressed={channelId === channel.id}
                          className={`text-left text-sm ${channelId === channel.id ? "font-bold text-ink" : "text-ink/70"}`}
                        >
                          #{channel.name}
                          <span className="ml-2 text-xs text-ink/40">{CHANNEL_TYPE_LABEL[channel.type] ?? channel.type}</span>
                        </button>
                        <label className="flex items-center gap-2 text-sm text-ink/60">
                          타입
                          <select
                            aria-label={`${channel.name} 채널 타입`}
                            value={channelTypeOf(channel.id) ?? ""}
                            disabled={saving !== null}
                            onChange={(event) =>
                              void save("channel", channel.id, CHANNEL_TYPE_MODULE, CHANNEL_TYPE_SETTING.key, event.target.value || null)
                            }
                            className="rounded-lg border border-ink/15 bg-white px-2 py-1.5 text-sm text-ink"
                          >
                            <option value="">미지정</option>
                            {CHANNEL_TYPES.map((type) => (
                              <option key={type.value} value={type.value}>{type.label}</option>
                            ))}
                          </select>
                        </label>
                      </li>
                    ))}
                </ul>
              ) : (
                <form
                  className="mt-4 flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (/^\d{15,22}$/.test(manualChannelId)) setChannelId(manualChannelId);
                  }}
                >
                  <label className="text-sm text-ink/60" htmlFor="manual-channel">채널 ID</label>
                  <input
                    id="manual-channel"
                    value={manualChannelId}
                    onChange={(event) => setManualChannelId(event.target.value.trim())}
                    inputMode="numeric"
                    placeholder="123456789012345678"
                    className="rounded-lg border border-ink/15 px-3 py-2 font-mono text-sm text-ink"
                  />
                  <button type="submit" className="rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white">
                    이 채널 설정하기
                  </button>
                </form>
              )}
              {designations.size > 0 && (
                <p className="mt-4 text-xs text-ink/45">
                  지정 현황: {CHANNEL_TYPES.filter((t) => designations.has(t.value))
                    .map((t) => `${t.label} ${designations.get(t.value)?.length ?? 0}개`)
                    .join(" · ")}
                </p>
              )}
              {channelId && detail.channels.length === 0 && (
                <label className="mt-4 flex items-center gap-2 text-sm text-ink/60">
                  선택한 채널 타입
                  <select
                    aria-label="선택한 채널 타입"
                    value={channelTypeOf(channelId) ?? ""}
                    disabled={saving !== null}
                    onChange={(event) =>
                      void save("channel", channelId, CHANNEL_TYPE_MODULE, CHANNEL_TYPE_SETTING.key, event.target.value || null)
                    }
                    className="rounded-lg border border-ink/15 bg-white px-2 py-1.5 text-sm text-ink"
                  >
                    <option value="">미지정</option>
                    {CHANNEL_TYPES.map((type) => (
                      <option key={type.value} value={type.value}>{type.label}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <div className="mt-6 grid gap-4 lg:grid-cols-2">
            {adminModules.map((mod) => {
              const definitions = mod.settings.filter((def) => def.scopes.includes(layer));
              if (definitions.length === 0) return null;
              return (
                <article key={mod.key} className="rounded-2xl border border-ink/10 bg-white p-5">
                  <h3 className="font-bold text-ink">{mod.label}</h3>
                  <p className="mt-1 text-sm text-ink/55">{mod.description}</p>
                  <div className="mt-4 space-y-4">
                    {definitions.map((definition) => (
                      <SettingControl
                        key={definition.key}
                        definition={definition}
                        moduleKey={mod.key}
                        layer={layer}
                        detail={detail}
                        userId={me.user!.id}
                        channelId={channelId}
                        saving={saving !== null}
                        onSave={(value) =>
                          void save(
                            layer,
                            layer === "channel" ? channelId : undefined,
                            mod.key,
                            definition.key,
                            value,
                          )
                        }
                      />
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
          {layer === "channel" && !channelId && (
            <p className="mt-4 text-sm text-ink/55">채널을 먼저 선택하면 채널 층 설정을 바꿀 수 있어요.</p>
          )}
        </section>
      )}
    </Shell>
  );
}

function Shell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <main className={`mx-auto min-h-screen px-5 py-14 sm:px-8 ${wide ? "max-w-6xl" : "max-w-3xl"}`}>
      <p className="mb-8 text-sm font-bold tracking-tight text-ink">
        Muel <span className="ml-1 rounded-full bg-[#a2e61d] px-2 py-0.5 text-xs font-semibold">admin</span>
      </p>
      {children}
    </main>
  );
}

function SettingControl({
  definition,
  moduleKey,
  layer,
  detail,
  userId,
  channelId,
  saving,
  onSave,
}: {
  definition: SettingDefinition;
  moduleKey: string;
  layer: SettingScope;
  detail: GuildDetail;
  userId: string;
  channelId: string;
  saving: boolean;
  onSave: (value: SettingValue | null) => void;
}) {
  const scopeId = layer === "guild" ? detail.guild.id : layer === "user" ? userId : channelId;
  const stored = detail.settings.find(
    (row) => row.scopeType === layer && row.scopeId === scopeId && row.moduleKey === moduleKey && row.settingKey === definition.key,
  );
  const resolved = resolveSetting(definition, moduleKey, detail.settings, {
    guildId: detail.guild.id,
    channelId: channelId || undefined,
    userId,
  });
  const disabled = saving || (layer === "channel" && !channelId);
  const current = stored?.value ?? definition.defaultValue;

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 max-w-sm">
        <p className="text-sm font-semibold text-ink">{definition.label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink/50">{definition.description}</p>
        <p className="mt-1 text-xs text-ink/40">
          현재 적용값: {formatValue(definition, resolved.value)}
          {" · "}
          {resolved.source === "default" ? "기본값" : `${SCOPE_LABEL[resolved.source]} 층`}
          {stored ? "" : " · 이 층에는 저장된 값 없음"}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {definition.type === "boolean" ? (
          <button
            type="button"
            role="switch"
            aria-checked={current === true}
            aria-label={definition.label}
            disabled={disabled}
            onClick={() => onSave(current !== true)}
            className={`relative h-7 w-12 rounded-full transition disabled:opacity-40 ${current === true ? "bg-[#a2e61d]" : "bg-ink/15"}`}
          >
            <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${current === true ? "left-6" : "left-1"}`} />
          </button>
        ) : (
          <select
            aria-label={definition.label}
            value={String(current)}
            disabled={disabled}
            onChange={(event) => onSave(event.target.value)}
            className="rounded-lg border border-ink/15 bg-white px-2 py-1.5 text-sm text-ink disabled:opacity-40"
          >
            {(definition.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        )}
        {stored && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSave(null)}
            className="rounded-full border border-ink/15 px-3 py-1.5 text-xs font-semibold text-ink/60 transition hover:border-ink/40 disabled:opacity-40"
          >
            기본값으로
          </button>
        )}
      </div>
    </div>
  );
}

function formatValue(definition: SettingDefinition, value: SettingValue): string {
  if (definition.type === "boolean") return value === true ? "켬" : "끔";
  return definition.options?.find((option) => option.value === value)?.label ?? String(value);
}
