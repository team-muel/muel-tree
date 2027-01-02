"use client";

import { useEffect, useId, useState } from "react";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_TITLE_MAX,
  Announcement,
  BotFeatures,
  BotSettingsChange,
  BotSettingsView,
  MAX_ANNOUNCEMENTS,
  PostableChannel,
} from "@/config/bot-settings";
import {
  ALL_DAYS,
  DAY_LABELS,
  DEFAULT_TIME_ZONE,
  QOTD_CATCH_UP_MS,
  describeDays,
  describeInstant,
  describeTime,
  dueOccurrence,
  nextOccurrence,
} from "@/lib/muel-schedule";
import { errorText, fetchJson } from "./admin-api";

type Notice = { tone: "ok" | "bad"; text: string; login?: boolean };
type Save = (change: BotSettingsChange) => Promise<{ ok: boolean; notice: Notice }>;
type Feature = "welcome" | "post";

const input = "min-h-11 w-full rounded-xl border border-ink/25 bg-white px-3 text-base text-ink sm:text-sm";
const primary = "min-h-11 rounded-full bg-ink px-5 text-sm font-semibold text-white transition hover:bg-ink/80 disabled:bg-ink/30";
const quiet = "min-h-11 rounded-full border border-ink/25 px-4 text-sm font-semibold transition hover:border-ink/60 disabled:opacity-50";

/** The three features muel-bot reads. Remount (key) when the server changes. */
export function BotSettings({ initial, loginHref }: { initial: BotSettingsView; loginHref: string }) {
  const [features, setFeatures] = useState<BotFeatures>(initial.features);
  const url = `/api/admin/guilds/${initial.guild.id}/bot-settings`;

  const save: Save = async (change) => {
    const result = await fetchJson<{ ok: boolean; features: BotFeatures | null }>(url, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(change),
    });
    if (result.status === 200 && result.data) {
      if (result.data.features) {
        setFeatures(result.data.features);
        return { ok: true, notice: { tone: "ok", text: "저장했어요." } };
      }
      return { ok: true, notice: { tone: "ok", text: "저장했어요. 새로고침하면 바뀐 값이 보여요." } };
    }
    if (result.data?.error === "announcement_preparing") {
      setFeatures(prev => ({ ...prev, announcements: [], announcementsEditable: false }));
    }
    if (result.data?.error === "conflict") {
      // Someone changed it meanwhile. Load that version so a second save is a
      // knowing choice, and leave what was typed alone.
      const fresh = await fetchJson<BotSettingsView>(url);
      if (fresh.status === 200 && fresh.data) setFeatures(fresh.data.features);
      return {
        ok: false,
        notice: { tone: "bad", text: "그사이 Discord나 다른 관리자가 이 설정을 바꿨어요. 아직 저장하지 않았으니 확인하고 다시 저장해 주세요." },
      };
    }
    return {
      ok: false,
      notice: {
        tone: "bad",
        text: errorText(result, "저장하지 못했어요. 잠시 후 다시 시도해 주세요."),
        login: result.status === 401,
      },
    };
  };

  const shared = { channels: initial.channels, save, loginHref };
  return (
    <div>
      <h2 className="text-2xl font-bold">{initial.guild.name}</h2>
      <p className="mt-1 text-sm text-ink/65">편집 가능한 항목은 Discord 명령과 같은 설정이에요. 준비 중인 항목은 Discord에서 관리해 주세요.</p>
      <div className="mt-6 space-y-5">
        <WelcomeCard {...shared} value={features.welcome} />
        <QotdCard {...shared} value={features.qotd} questions={features.questions} />
        {features.announcementsEditable ? (
          <AnnouncementsCard {...shared} rows={features.announcements} roles={initial.roles} />
        ) : (
          <section className="rounded-3xl border border-ink/15 bg-white p-5 sm:p-6" aria-label="반복 공지 준비 중">
            <h3 className="text-xl font-bold">반복 공지 · 준비 중</h3>
            <p className="mt-2 text-sm text-ink/70">웹 편집은 아직 준비 중이에요. 기존 반복 공지의 실행은 바뀌지 않으며, 지금은 Discord의 /반복공지에서 관리해 주세요.</p>
          </section>
        )}
      </div>
    </div>
  );
}

type Shared = { channels: PostableChannel[]; save: Save; loginHref: string };

/** The current time for previews, kept fresh while the page stays open. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useSaving(save: Save) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const run = async (change: BotSettingsChange) => {
    setBusy(true);
    setNotice(null);
    const result = await save(change);
    setBusy(false);
    setNotice(result.notice);
    return result.ok;
  };
  return { busy, notice, setNotice, run };
}

function WelcomeCard({ channels, save, loginHref, value }: Shared & { value: BotFeatures["welcome"] }) {
  const [enabled, setEnabled] = useState(value?.enabled ?? false);
  const [channelId, setChannelId] = useState(value?.channelId ?? "");
  const { busy, notice, setNotice, run } = useSaving(save);
  const dirty = enabled !== (value?.enabled ?? false) || channelId !== (value?.channelId ?? "");
  const edit = (change: () => void) => { change(); setNotice(null); };

  return (
    <Card title="환영 인사" description="새 멤버가 들어오면 고른 채널에서 맞이해요." live={value?.enabled ?? false}>
      <Toggle label="환영 인사 켜기" checked={enabled} onChange={(next) => edit(() => setEnabled(next))} />
      <ChannelField channels={channels} value={channelId} feature="welcome" onChange={(next) => edit(() => setChannelId(next))} />
      <SaveRow
        notice={notice}
        loginHref={loginHref}
        busy={busy}
        disabled={!dirty || !channelId}
        onSave={() => void run({ kind: "welcome", enabled, channelId, expectedUpdatedAt: value?.updatedAt ?? null })}
      />
    </Card>
  );
}

function QotdCard({
  channels, save, loginHref, value, questions,
}: Shared & { value: BotFeatures["qotd"]; questions: BotFeatures["questions"] }) {
  const [enabled, setEnabled] = useState(value?.enabled ?? false);
  const [channelId, setChannelId] = useState(value?.channelId ?? "");
  const [time, setTime] = useState(describeTime(value?.hour ?? 21, value?.minute ?? 0));
  const [openThread, setOpenThread] = useState(value?.openThread ?? true);
  const { busy, notice, setNotice, run } = useSaving(save);
  const edit = (change: () => void) => { change(); setNotice(null); };
  const now = useNow();
  const clock = readTime(time);
  const dirty =
    enabled !== (value?.enabled ?? false) ||
    channelId !== (value?.channelId ?? "") ||
    (value !== null && (time !== describeTime(value.hour, value.minute) || openThread !== value.openThread));
  const warnings = channels.find((channel) => channel.id === channelId)?.missing?.warnings ?? [];
  const relevant = warnings.filter((name) => openThread || name !== "공개 스레드 만들기");
  // The bot posts a missed question for up to two hours, so this save could post at once.
  const mayPostNow = enabled && dirty && clock !== null && dueOccurrence(
    { daysMask: ALL_DAYS, ...clock, timeZone: DEFAULT_TIME_ZONE }, now, QOTD_CATCH_UP_MS,
  ) !== null;

  return (
    <Card title="오늘의 질문" description="매일 정한 시각에 질문을 하나 올려요." live={value?.enabled ?? false}>
      <Toggle label="오늘의 질문 켜기" checked={enabled} onChange={(next) => edit(() => setEnabled(next))} />
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <ChannelField channels={channels} value={channelId} feature="post" onChange={(next) => edit(() => setChannelId(next))} />
        <TimeField value={time} onChange={(next) => edit(() => setTime(next))} />
      </div>
      <Toggle label="질문마다 답글 스레드 열기" checked={openThread} onChange={(next) => edit(() => setOpenThread(next))} />
      {relevant.length > 0 && (
        <p className="text-sm text-ink/70">이 채널에서 Muel에게 {relevant.join(", ")} 권한이 없어서 일부가 안 될 수 있어요.</p>
      )}
      {mayPostNow && (
        <p className="text-sm text-ink/70">정한 시각이 지난 지 2시간이 안 됐어요. 오늘 질문이 아직 없다면 저장한 뒤 바로 올라갈 수 있어요.</p>
      )}
      <p className="text-sm text-ink/65">
        준비된 질문 {questions.ready}개, 검토를 기다리는 제안 {questions.pending}개. 질문을 넣고 검토하는 일은 Discord의 /오늘의질문에서 해 주세요.
      </p>
      <SaveRow
        notice={notice}
        loginHref={loginHref}
        busy={busy}
        disabled={!dirty || !channelId || !clock}
        onSave={() => clock && void run({ kind: "qotd", enabled, channelId, ...clock, openThread, expectedUpdatedAt: value?.updatedAt ?? null })}
      />
    </Card>
  );
}

function AnnouncementsCard({
  channels, save, loginHref, rows, roles,
}: Shared & { rows: Announcement[]; roles: BotSettingsView["roles"] }) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const full = rows.length >= MAX_ANNOUNCEMENTS;
  const row = rows.find((item) => item.id === editing) ?? null;

  // The form replaces the list. It stays mounted if its row is deleted elsewhere,
  // so the typed text survives and can be saved as a new announcement.
  return (
    <Card title="반복 공지" description="정한 요일과 시각에 공지를 올려요." live={rows.some((item) => item.enabled)}>
      {editing !== null ? (
        <>
          {editing !== "new" && !row && (
            <p role="alert" className="text-sm">고치던 공지는 이미 지워졌어요. 저장하면 새 공지로 만들어요.</p>
          )}
          <AnnouncementForm
            key={editing}
            row={row}
            channels={channels}
            roles={roles}
            save={save}
            loginHref={loginHref}
            onClose={(next) => { setEditing(null); setNotice(next); }}
          />
        </>
      ) : (
        <>
          {rows.length === 0 ? (
            <p className="text-sm text-ink/65">아직 공지가 없어요.</p>
          ) : (
            <ul className="divide-y divide-ink/10 border-y border-ink/10">
              {rows.map((item) => (
                <li key={item.id} className="py-4">
                  <AnnouncementItem
                    row={item}
                    channels={channels}
                    roles={roles}
                    save={save}
                    loginHref={loginHref}
                    onEdit={() => { setEditing(item.id); setNotice(null); }}
                    onAct={() => setNotice(null)}
                    onDeleted={() => setNotice({ tone: "ok", text: "지웠어요." })}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={full} onClick={() => { setEditing("new"); setNotice(null); }} className={primary}>새 공지</button>
            <span className="text-sm text-ink/65">{rows.length}/{MAX_ANNOUNCEMENTS}개{full && ". 새로 만들려면 하나를 지워 주세요."}</span>
            <NoticeText notice={notice} loginHref={loginHref} />
          </div>
        </>
      )}
    </Card>
  );
}

function AnnouncementItem({
  row, channels, roles, save, loginHref, onEdit, onAct, onDeleted,
}: Shared & {
  row: Announcement;
  roles: BotSettingsView["roles"];
  onEdit: () => void;
  onAct: () => void;
  onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { busy, notice, run } = useSaving(save);
  const channel = channels.find((item) => item.id === row.channelId);
  const role = roles.find((item) => item.id === row.mentionRoleId);
  const now = useNow();
  const next = row.enabled ? nextOccurrence(row, now) : null;
  const title = row.title || "공지";

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h4 className="font-semibold">{title}</h4>
          <p className="mt-0.5 text-sm text-ink/70">
            {describeDays(row.daysMask)} {describeTime(row.hour, row.minute)} · {channel ? `#${channel.name}` : "없어진 채널"}
            {row.mentionRoleId && ` · ${role ? `@${role.name}에게 알림` : "알릴 역할이 없어짐"}`}
          </p>
          <p className="mt-0.5 text-sm text-ink/70">{next ? `다음 ${describeInstant(next.atMs, row.timeZone)}` : "멈춤"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={onEdit} className={quiet} aria-label={`${title} 고치기`}>고치기</button>
          <button
            type="button"
            disabled={busy}
            aria-label={`${title} ${row.enabled ? "멈추기" : "다시 켜기"}`}
            onClick={() => {
              onAct();
              void run({ kind: "announcement.enabled", id: row.id, expectedUpdatedAt: row.updatedAt, enabled: !row.enabled });
            }}
            className={quiet}
          >
            {row.enabled ? "멈추기" : "다시 켜기"}
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirming(true)} className={quiet} aria-label={`${title} 지우기`}>지우기</button>
        </div>
      </div>
      <p className="mt-2 line-clamp-2 whitespace-pre-line text-sm text-ink/70 [overflow-wrap:anywhere]">{row.body}</p>
      {confirming && (
        <div role="alertdialog" aria-label={`${title} 지우기 확인`} className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-[#ff9b82]/25 p-3">
          <p className="mr-auto text-sm">지우면 되돌릴 수 없어요.</p>
          <button type="button" autoFocus onClick={() => setConfirming(false)} className={quiet}>그만두기</button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              onAct();
              if (await run({ kind: "announcement.delete", id: row.id, expectedUpdatedAt: row.updatedAt })) onDeleted();
              else setConfirming(false);
            }}
            className="min-h-11 rounded-full bg-[#a8321a] px-5 text-sm font-semibold text-white transition hover:bg-[#8a2814] disabled:opacity-50"
          >
            지우기
          </button>
        </div>
      )}
      <NoticeText notice={notice} loginHref={loginHref} />
    </div>
  );
}

function AnnouncementForm({
  row, channels, roles, save, loginHref, onClose,
}: Shared & { row: Announcement | null; roles: BotSettingsView["roles"]; onClose: (notice: Notice | null) => void }) {
  const fieldId = useId();
  const [daysMask, setDaysMask] = useState(row?.daysMask ?? 0);
  const [time, setTime] = useState(row ? describeTime(row.hour, row.minute) : "");
  const [channelId, setChannelId] = useState(row?.channelId ?? "");
  const [title, setTitle] = useState(row?.title ?? "");
  const [body, setBody] = useState(row?.body ?? "");
  const [roleId, setRoleId] = useState(roles.some((role) => role.id === row?.mentionRoleId) ? row!.mentionRoleId! : "");
  const { busy, notice, run } = useSaving(save);
  const now = useNow();
  const clock = readTime(time);
  const next = clock && daysMask ? nextOccurrence({ daysMask, ...clock, timeZone: row?.timeZone ?? DEFAULT_TIME_ZONE }, now) : null;
  const ready = daysMask > 0 && clock !== null && channelId !== "" && body.trim() !== "";

  return (
    <form
      className="space-y-4 rounded-xl bg-ink/5 p-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!ready || !clock || busy) return;
        const values = { channelId, title: title.trim(), body: body.trim(), daysMask, ...clock, mentionRoleId: roleId || null };
        const ok = await run(row
          ? { kind: "announcement.update", id: row.id, expectedUpdatedAt: row.updatedAt, ...values }
          : { kind: "announcement.create", ...values });
        if (ok) onClose({ tone: "ok", text: row ? "고쳤어요." : "만들었어요." });
      }}
    >
      <h4 className="font-semibold">{row ? "공지 고치기" : "새 공지"}</h4>
      <fieldset>
        <legend className="text-sm font-semibold">요일</legend>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {DAY_LABELS.map((label, index) => {
            const on = (daysMask & (1 << index)) !== 0;
            return (
              <button
                key={label}
                type="button"
                aria-pressed={on}
                aria-label={`${label}요일`}
                onClick={() => setDaysMask(daysMask ^ (1 << index))}
                className={`h-11 w-11 rounded-full border text-sm font-semibold transition ${on ? "border-ink bg-ink text-white" : "border-ink/25 bg-white hover:border-ink/60"}`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <ChannelField channels={channels} value={channelId} feature="post" onChange={setChannelId} />
        <TimeField value={time} onChange={setTime} />
      </div>
      <div>
        <label htmlFor={`${fieldId}-title`} className="text-sm font-semibold">제목</label>
        <input id={`${fieldId}-title`} value={title} maxLength={ANNOUNCEMENT_TITLE_MAX} placeholder="공지" onChange={(event) => setTitle(event.target.value)} className={`mt-1.5 ${input}`} />
      </div>
      <div>
        <label htmlFor={`${fieldId}-body`} className="text-sm font-semibold">내용</label>
        <textarea id={`${fieldId}-body`} value={body} rows={5} maxLength={ANNOUNCEMENT_BODY_MAX} onChange={(event) => setBody(event.target.value)} className={`mt-1.5 py-2.5 leading-relaxed ${input}`} />
        <p className="mt-1 text-right text-xs text-ink/65">{body.length}/{ANNOUNCEMENT_BODY_MAX}</p>
      </div>
      <div>
        <label htmlFor={`${fieldId}-role`} className="text-sm font-semibold">알릴 역할</label>
        <select id={`${fieldId}-role`} value={roleId} onChange={(event) => setRoleId(event.target.value)} className={`mt-1.5 ${input}`}>
          <option value="">알림 없이 올리기</option>
          {roles.map((role) => <option key={role.id} value={role.id}>@{role.name}</option>)}
        </select>
      </div>
      {next && (!row || row.enabled) && (
        <p className="text-sm text-ink/70">저장하면 {describeInstant(next.atMs, row?.timeZone ?? DEFAULT_TIME_ZONE)}에 {row ? "다음으로" : "처음"} 올라가요.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!ready || busy} className={primary}>{busy ? "저장하는 중…" : "저장"}</button>
        <button type="button" disabled={busy} onClick={() => onClose(null)} className={quiet}>그만두기</button>
        <NoticeText notice={notice} loginHref={loginHref} />
      </div>
    </form>
  );
}

function readTime(value: string): { hour: number; minute: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

function Card({ title, description, live, children }: { title: string; description: string; live: boolean; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-ink/15 bg-white p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <h3 className="text-lg font-bold">{title}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${live ? "bg-[#a2e61d]" : "bg-ink/10"}`}>{live ? "켜짐" : "꺼짐"}</span>
      </div>
      <p className="mt-1 text-sm text-ink/65">{description}</p>
      <div className="mt-5 space-y-4">{children}</div>
    </section>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex min-h-11 items-center gap-3 text-left text-sm font-semibold">
      <span aria-hidden="true" className={`relative h-7 w-12 shrink-0 rounded-full border transition ${checked ? "border-ink bg-[#a2e61d]" : "border-ink/40 bg-ink/10"}`}>
        <span className={`absolute top-[3px] h-5 w-5 rounded-full bg-ink transition-all ${checked ? "left-[23px]" : "left-[3px]"}`} />
      </span>
      {label}
    </button>
  );
}

function ChannelField({
  channels, value, feature, onChange,
}: { channels: PostableChannel[]; value: string; feature: Feature; onChange: (next: string) => void }) {
  const fieldId = useId();
  const channel = channels.find((item) => item.id === value);
  const missing = channel?.missing?.[feature] ?? [];
  return (
    <div>
      <label htmlFor={fieldId} className="text-sm font-semibold">채널</label>
      <select id={fieldId} value={value} onChange={(event) => onChange(event.target.value)} className={`mt-1.5 ${input}`}>
        <option value="" disabled>채널을 골라 주세요</option>
        {value && !channel && <option value={value}>없어진 채널</option>}
        {channels.map((item) => <option key={item.id} value={item.id}>#{item.name}</option>)}
      </select>
      {missing.length > 0 && (
        <p className="mt-1.5 text-sm text-[#a8321a]">이 채널에서 Muel에게 {missing.join(", ")} 권한이 없어요. Discord에서 권한을 먼저 주세요.</p>
      )}
    </div>
  );
}

function TimeField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const fieldId = useId();
  return (
    <div>
      <label htmlFor={fieldId} className="text-sm font-semibold">시각 (한국 시간)</label>
      <input id={fieldId} type="time" value={value} onChange={(event) => onChange(event.target.value)} className={`mt-1.5 ${input}`} />
    </div>
  );
}

function SaveRow({
  notice, loginHref, busy, disabled, onSave,
}: { notice: Notice | null; loginHref: string; busy: boolean; disabled: boolean; onSave: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button type="button" disabled={disabled || busy} onClick={onSave} className={primary}>{busy ? "저장하는 중…" : "저장"}</button>
      <NoticeText notice={notice} loginHref={loginHref} />
    </div>
  );
}

function NoticeText({ notice, loginHref }: { notice: Notice | null; loginHref: string }) {
  return (
    <span aria-live="polite" className={`min-w-0 flex-1 basis-56 text-sm empty:hidden ${notice?.tone === "bad" ? "text-[#a8321a]" : "text-ink/75"}`}>
      {notice && <>{notice.text}{notice.login && <> <a href={loginHref} className="font-semibold underline">로그인</a></>}</>}
    </span>
  );
}
