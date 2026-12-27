"use client";

import { useEffect, useRef, useState } from "react";
import { appFetch } from "@/lib/app-fetch";
import { initDiscord, isInsideDiscord } from "@/lib/discord";
import {
  defaultMemberLeftSettings, MEMBER_LEFT_TONE, memberLeftAck, memberLeftRead, memberLeftSave, memberLeftTemplate,
  renderMemberLeftTemplate, type MemberLeftRead, type MemberLeftSettings,
} from "@/lib/muel-member-left-contract";

const DEMO_CHANNELS = [
  { id: "100000000000000001", name: "예시 채널 A" },
  { id: "100000000000000002", name: "예시 채널 B" },
];
const initialDraft = () => defaultMemberLeftSettings(DEMO_CHANNELS[0].id);
const fields = [
  ["show_nickname", "서버 닉네임"],
  ["show_joined_at", "서버 입장일"],
  ["show_created_at", "계정 생성일"],
  ["show_banner", "프로필 배너"],
] as const;
const baseDraft = (panel: MemberLeftRead): MemberLeftSettings => {
  if (!panel.config) return defaultMemberLeftSettings(panel.channels[0]?.id ?? "");
  const { guild_id, updated_at, ...settings } = panel.config;
  void guild_id; void updated_at;
  return settings;
};
const statuses = {
  claimed: "접수", sent: "전송 확인", failed: "실패", uncertain: "확인 필요",
} as const;
const displayDate = (value: string) => new Intl.DateTimeFormat("ko-KR", {
  dateStyle: "short", timeStyle: "short", timeZone: "Asia/Seoul",
}).format(new Date(value));

function Preview({ draft, bot }: { draft: MemberLeftSettings; bot: boolean }) {
  const valid = memberLeftTemplate.safeParse(draft.message_template).success;
  return (
    <div className="rounded-2xl bg-[#292c31] px-4 py-5 text-[#e4e5e8]">
      <p className="mb-3 text-xs font-medium">Discord 카드 예시 · 가상 인물과 날짜만 사용</p>
      <article aria-label="퇴장 카드 미리보기" className="rounded-md border-l-4 bg-[#202225] p-4 shadow-sm"
        style={{ borderLeftColor: MEMBER_LEFT_TONE }}>
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-bold text-white">{bot ? "봇 퇴장" : "Member Left · 멤버 퇴장"}</h3>
            <p className="mt-2 break-words text-sm"><span className="rounded bg-[#3d4273] px-1 text-[#dee3ff]">@샘플 사용자</span>{" "}
              <span className="text-[#c7c9d1]">sample.user#0000</span></p>
            {valid ? <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed">{renderMemberLeftTemplate(draft.message_template, {
              user: "@샘플 사용자", server: "예시 서버", memberCount: "128",
            })}</p> : <p className="mt-3 text-sm text-[#ffb895]">올바른 변수로 수정하면 문구를 미리 볼 수 있어요.</p>}
          </div>
          <div aria-label="가상 아바타" className="grid h-14 w-14 shrink-0 place-items-center rounded-md bg-[#5c6b77] text-2xl font-bold text-white">S</div>
        </div>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          {draft.show_nickname && <div><dt className="font-semibold text-white">서버 닉네임</dt><dd>샘플</dd></div>}
          {draft.show_joined_at && <div><dt className="font-semibold text-white">서버 입장일</dt><dd>2026.06.01 (예시)</dd></div>}
          {draft.show_created_at && <div><dt className="font-semibold text-white">계정 생성일</dt><dd>2025.04.12 (예시)</dd></div>}
        </dl>
        {draft.show_banner && <div role="img" aria-label="가상 배너 미리보기" className="mt-4 grid h-16 place-items-center rounded-md bg-linear-to-r from-[#6c7279] to-[#d99b61] text-xs font-semibold text-[#141414]">예시 배너</div>}
        <p className="mt-3 border-t border-white/10 pt-3 text-xs text-[#d1d3d7]">ID: 샘플 · 퇴장 시각: 2026.12.27 12:00 (예시)</p>
      </article>
      <p className="mt-3 text-xs text-[#d1d3d7]">문구와 정보가 한 카드에 들어갑니다. 멘션은 표시만 하고 알림을 보내지 않습니다.</p>
    </div>
  );
}

export default function MemberLeftPanel() {
  const [draft, setDraft] = useState<MemberLeftSettings>(initialDraft);
  const [panel, setPanel] = useState<MemberLeftRead | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("실제 서버와 연결되지 않았습니다. 아래는 저장되지 않는 예시 설정입니다.");
  const [botPreview, setBotPreview] = useState(false);
  const [testConfirmed, setTestConfirmed] = useState(false);
  const [testUnconfirmed, setTestUnconfirmed] = useState(false);
  const access = useRef<{ token: string; guild: string } | null>(null);
  const displayExpiry = useRef<number | null>(null);
  useEffect(() => () => {
    if (displayExpiry.current !== null) window.clearTimeout(displayExpiry.current);
    access.current = null;
  }, []);
  const live = panel !== null;
  const channels = panel?.channels ?? DEMO_CHANNELS;
  const changed = live && JSON.stringify(draft) !== JSON.stringify(baseDraft(panel));
  const validTemplate = memberLeftTemplate.safeParse(draft.message_template).success;
  const validChannel = channels.some(channel => channel.id === draft.channel_id);
  const conflictsCleared = draft.dyno_disabled_confirmed && draft.alrohang_disabled_confirmed;
  const canEnable = !live || (panel.scope === "godak" && panel.runtime_enabled);
  const canSave = live && changed && !busy && validTemplate && validChannel && (!draft.enabled || (canEnable && conflictsCleared));
  const canTest = live && panel.scope === "home" && panel.test_allowed && !changed
    && validChannel && testConfirmed && !busy && !testUnconfirmed;

  function patch<K extends keyof MemberLeftSettings>(field: K, value: MemberLeftSettings[K]) {
    setDraft(current => ({ ...current, [field]: value }));
    setTestConfirmed(false);
  }
  function disconnect(message: string) {
    if (displayExpiry.current !== null) window.clearTimeout(displayExpiry.current);
    displayExpiry.current = null;
    access.current = null; setPanel(null); setDraft(initialDraft()); setTestConfirmed(false);
    setNotice(message);
  }
  async function readPanel(): Promise<boolean> {
    const connection = access.current;
    if (!connection) return false;
    try {
      const res = await appFetch("/api/muel/admin/member-left?guild=" + encodeURIComponent(connection.guild), {
        headers: { Authorization: "Bearer " + connection.token },
        credentials: "omit", cache: "no-store",
      });
      if (access.current !== connection) return false;
      if (!res.ok) {
        disconnect(res.status === 403 ? "관리 권한 또는 운영 연결을 확인하지 못했습니다. 실제 데이터는 표시하지 않습니다."
          : "서버 상태를 확인하지 못했습니다. 연결을 닫았습니다.");
        return false;
      }
      const body: unknown = await res.json();
      if (access.current !== connection) return false;
      const parsed = memberLeftRead.safeParse((body as { panel?: unknown } | null)?.panel);
      if (!parsed.success || parsed.data.guild_id !== connection.guild) {
        disconnect("서버 응답을 검증하지 못했습니다. 연결을 닫았습니다.");
        return false;
      }
      setPanel(parsed.data); setDraft(baseDraft(parsed.data)); setTestConfirmed(false);
      if (displayExpiry.current !== null) window.clearTimeout(displayExpiry.current);
      // Displayed private configuration/history is not valid indefinitely. Do not poll
      // in the background; an explicit re-read may renew the 45-second display window.
      displayExpiry.current = window.setTimeout(() => disconnect("보호 표시 시간이 만료되었습니다. 관리 정보와 편집 중인 값을 지웠습니다. 다시 연결하세요."), 45_000);
      return true;
    } catch {
      if (access.current === connection) disconnect("서버 상태를 확인하지 못했습니다. 연결을 닫았습니다.");
      return false;
    }
  }
  async function connect() {
    if (busy) return;
    const id = process.env.NEXT_PUBLIC_WEAVE_DISCORD_CLIENT_ID;
    // Never start OAuth or request a pasted token in the ordinary standalone browser.
    if (!id || window.location.hostname !== id + ".discordsays.com" || !isInsideDiscord()) {
      setNotice("일반 웹에서는 아직 관리 세션을 연결할 수 없습니다. 기존 Weave Discord Activity에서만 연결을 시도할 수 있습니다.");
      return;
    }
    setBusy(true);
    try {
      const session = await initDiscord("weave");
      if (!session?.accessToken || !session.context.guildId) {
        disconnect("Discord 계정 및 서버 선택을 확인하지 못했습니다.");
        return;
      }
      // Guild is only the requested target; Bot validates current access independently.
      access.current = { token: session.accessToken, guild: session.context.guildId };
      if (await readPanel()) setNotice("현재 서버 관리 권한을 확인했습니다. 45초 후 표시 정보를 지우며, 각 변경·테스트에서 권한을 다시 확인합니다.");
    } catch { disconnect("Discord 연결을 확인하지 못했습니다."); }
    finally { setBusy(false); }
  }
  async function refresh() {
    if (busy || !access.current) return;
    setBusy(true);
    try { if (await readPanel()) setNotice("서버의 현재 설정 및 최근 기록을 다시 읽었습니다."); }
    finally { setBusy(false); }
  }
  async function action(operation: "save" | "test") {
    const connection = access.current;
    if (!panel || !connection || busy || (operation === "save" ? !canSave : !canTest)) return;
    const payload = operation === "save"
      ? { ...draft, expected_updated_at: panel.config?.updated_at ?? null }
      : { channel_id: draft.channel_id, test_confirmed: true };
    if (operation === "save" && !memberLeftSave.safeParse(payload).success) return;
    setBusy(true); setTestConfirmed(false);
    try {
      // A new explicit user action has a new request ID. Never automatically retry.
      const result = await appFetch("/api/muel/admin/member-left", {
        method: "POST", headers: { Authorization: "Bearer " + connection.token, "Content-Type": "application/json" },
        credentials: "omit", cache: "no-store",
        body: JSON.stringify({ operation, guild_id: connection.guild, request_id: crypto.randomUUID(), payload }),
      });
      const acknowledged = result.ok && memberLeftAck.safeParse(await result.json()).success;
      if (access.current !== connection) {
        if (operation === "test") setTestUnconfirmed(true);
        setNotice(acknowledged
          ? (operation === "test" ? "Home 테스트 전송은 확인됐습니다. 보호 표시가 만료되어 최근 기록은 다시 연결하여 확인하세요. 재전송하지 마세요." : "설정 저장은 확인됐습니다. 보호 표시가 만료되어 다시 연결해야 합니다.")
          : "보호 표시가 만료됐으며 처리 결과도 확인되지 않았습니다. 자동 재시도하지 않습니다.");
        return;
      }
      if (result.status === 403 || result.status === 401) {
        if (operation === "test") setTestUnconfirmed(true);
        disconnect("관리 권한을 다시 확인하지 못했습니다. 연결을 닫았습니다.");
        return;
      }
      if (!acknowledged) {
        if (result.status === 429) { setNotice("요청 한도에 도달했습니다. 조금 뒤 현재 상태를 확인하고 직접 재시도하세요."); return; }
        if (operation === "test") setTestUnconfirmed(true);
        // Re-read actual status rather than sending a second command; preserve the uncertainty.
        if (await readPanel()) setNotice(operation === "test"
          ? "테스트 전송 여부를 확인하지 못했습니다. Home 채널에서 직접 확인하기 전 재전송하지 마세요."
          : "저장 결과가 확인되지 않았거나 다른 관리자가 먼저 수정했습니다. 현재 서버 설정을 다시 읽었습니다.");
        return;
      }
      const refreshed = await readPanel();
      if (!refreshed && operation === "test") setTestUnconfirmed(true);
      setNotice(operation === "save"
        ? (refreshed ? "서버 설정 저장 및 재조회 완료." : "설정 저장은 확인됐지만 최근 상태 재조회는 실패했습니다. 다시 연결하세요.")
        : (refreshed ? "Home 가상 퇴장 메시지 한 건의 전송을 확인했습니다." : "Home 테스트 전송은 확인됐습니다. 최근 기록 재조회만 실패했으므로 재전송하지 마세요."));
    } catch {
      if (operation === "test") setTestUnconfirmed(true);
      await readPanel();
      setNotice("처리 결과를 확인하지 못했습니다. 자동 재시도하지 않습니다.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-ink/15 bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="rounded-full bg-ink/8 px-3 py-1 text-xs font-semibold">{live ? "권한 확인 · 서버 연결" : "잠금 · 로컬 예시"}</span>
            <h2 className="mt-3 text-xl font-bold">관리 연결 및 범위</h2>
            <p className="mt-2 max-w-2xl text-sm text-ink/75">
              퇴장 메시지 모듈만 지원합니다. 입장이나 다른 로그는 수집하지 않으며 외부 AI로 전송하지 않습니다.
              일반 웹에서는 인증 세션이 없어 실제 설정과 기록을 볼 수 없습니다. 연결 후 관리 정보는 45초 동안 표시됩니다.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {live ? <>
              <button onClick={refresh} disabled={busy} className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold disabled:opacity-50">상태 새로 읽기</button>
              <button onClick={() => disconnect("연결을 해제했습니다. 예시 미리보기만 표시합니다.")} disabled={busy}
                className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold disabled:opacity-50">연결 해제</button>
            </> : <button onClick={connect} disabled={busy} className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold disabled:opacity-50">
                {busy ? "권한 확인 중" : "Discord Activity에서 관리 연결"}
              </button>}
          </div>
        </div>
        <p role="status" aria-live="polite" className="mt-4 rounded-lg bg-[#f4f4f1] px-3 py-2 text-sm leading-relaxed">{notice}</p>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="min-w-0 rounded-2xl border border-ink/15 bg-white p-5 sm:p-6">
          <h2 className="text-xl font-bold">퇴장 메시지 설정 {live ? "" : "(예시)"}</h2>
          <p className="mt-2 text-sm text-ink/70">{live ? "서버의 현재 허용된 채널과 설정입니다." : "이곳에서 수정하는 값은 브라우저 메모리의 예시일 뿐 실제 서버에 저장되지 않습니다."}</p>
          <fieldset disabled={busy} className="mt-5 space-y-5 disabled:opacity-60">
            <label className="flex items-center justify-between gap-4 text-sm font-semibold">
              퇴장 로그 활성화
              <input type="checkbox" checked={draft.enabled} disabled={!draft.enabled && !canEnable} onChange={e => patch("enabled", e.target.checked)} className="h-5 w-5 accent-[#496c12]" />
            </label>
            {live && !canEnable && <p className="text-sm text-[#934925]">실제 퇴장 전송은 현재 잠겨 있습니다. Home은 테스트 전용이며 운영 스위치는 별도입니다.</p>}
            <div>
              <label htmlFor="member-left-channel" className="block text-sm font-semibold">전송 채널</label>
              <select id="member-left-channel" value={draft.channel_id} onChange={e => patch("channel_id", e.target.value)}
                className="mt-2 w-full rounded-xl border border-ink/20 bg-white p-3 text-sm">
                {!validChannel && <option value={draft.channel_id} disabled>사용 가능한 채널을 선택하세요</option>}
                {channels.map(channel => <option key={channel.id} value={channel.id}># {channel.name}</option>)}
              </select>
              {live && !validChannel && <p className="mt-1 text-sm text-[#934925]">기존 채널의 전송 권한을 확인하지 못했습니다.</p>}
            </div>
            <div>
              <label htmlFor="member-left-template" className="block text-sm font-semibold">함께 보낼 문구</label>
              <textarea id="member-left-template" maxLength={1000} rows={4} value={draft.message_template}
                aria-invalid={!validTemplate} aria-describedby="member-left-variables"
                onChange={e => patch("message_template", e.target.value)}
                className="mt-2 w-full resize-y rounded-xl border border-ink/20 p-3 text-sm" />
              <p id="member-left-variables" className="mt-2 text-xs text-ink/70">변수: {"{user}"} {"{server}"} {"{memberCount}"} · {draft.message_template.length}/1000</p>
              {!validTemplate && <p role="alert" className="mt-1 text-sm text-[#934925]">지원하지 않는 변수 또는 닫히지 않은 중괄호가 있습니다.</p>}
            </div>
            <fieldset className="rounded-xl border border-ink/15 p-4">
              <legend className="px-1 text-sm font-semibold">추가 표시 항목</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {fields.map(([field, label]) => <label key={field} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft[field]} onChange={e => patch(field, e.target.checked)} className="h-4 w-4 accent-[#496c12]" />{label}
                </label>)}
              </div>
              <p className="mt-3 text-xs text-ink/65">제목, 유저 표시, 썸네일, ID 및 퇴장 시각은 항상 표시합니다. 없는 정보는 표시할 수 없어요.</p>
            </fieldset>
            <fieldset className="rounded-xl border border-[#e6b269] bg-[#fff7e7] p-4">
              <legend className="px-1 text-sm font-semibold">중복 로그 예방</legend>
              <p className="text-sm leading-relaxed">Dyno나 알로항의 퇴장 로그가 동시에 켜져 있으면 중복될 수 있습니다. 두 봇의 퇴장 로그를 끈 뒤에만 Muel을 활성화하세요. 외부 봇의 실제 설정을 자동으로 확인하거나 변경하지 않습니다.</p>
              <div className="mt-3 space-y-2">
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={draft.dyno_disabled_confirmed} onChange={e => patch("dyno_disabled_confirmed", e.target.checked)} className="mt-1 accent-[#496c12]" />Dyno 멤버 퇴장 로그 끔 확인</label>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={draft.alrohang_disabled_confirmed} onChange={e => patch("alrohang_disabled_confirmed", e.target.checked)} className="mt-1 accent-[#496c12]" />알로항 멤버 퇴장 로그 끔 확인</label>
              </div>
              {draft.enabled && !conflictsCleared && <p role="alert" className="mt-3 text-sm font-semibold text-[#934925]">두 확인 항목이 모두 필요합니다.</p>}
            </fieldset>
          </fieldset>
          <button type="button" disabled={!canSave} onClick={() => action("save")}
            className="mt-5 w-full rounded-xl bg-[#a2e61d] px-4 py-3 text-sm font-bold text-ink disabled:bg-ink/8 disabled:text-ink/50">
            {live ? "설정 저장" : "설정 저장 · 연결 필요"}
          </button>
        </section>
        <section className="min-w-0 rounded-2xl border border-ink/15 bg-white p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xl font-bold">미리보기</h2>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={botPreview} onChange={e => setBotPreview(e.target.checked)} className="accent-[#496c12]" />봇 퇴장 예시</label>
          </div>
          <div className="mt-5"><Preview draft={draft} bot={botPreview} /></div>
          <div className="mt-6 rounded-xl border border-ink/15 p-4">
            <h3 className="font-semibold">Home 테스트 전송</h3>
            <p className="mt-2 text-sm text-ink/70">승인된 Home 채널의 가상 멤버 메시지 한 건만 전송합니다. 고닥 및 다른 서버에서는 테스트 전송할 수 없습니다. 실제 퇴장 기록을 만들지 않습니다.</p>
            {changed && <p className="mt-2 text-sm text-ink/70">테스트는 저장된 설정을 사용합니다. 먼저 설정을 저장하세요.</p>}
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input type="checkbox" checked={testConfirmed} disabled={!live || panel.scope !== "home" || !panel.test_allowed || busy || testUnconfirmed || Boolean(changed)}
                onChange={e => setTestConfirmed(e.target.checked)} className="mt-1 accent-[#496c12]" />Home 채널로 실제 테스트 메시지를 한 건 전송 확인
            </label>
            <button type="button" disabled={!canTest} onClick={() => action("test")} className="mt-3 w-full rounded-xl border border-ink/20 px-4 py-3 text-sm font-semibold disabled:bg-ink/5 disabled:text-ink/50">테스트 전송 {live && panel.scope === "home" ? "" : "· Home 권한 필요"}</button>
            {testUnconfirmed && <p className="mt-2 text-sm text-[#934925]" role="alert">전송 여부가 불명확합니다. 이 화면에서 재전송을 잠갔습니다.</p>}
          </div>
        </section>
      </div>
      <section className="rounded-2xl border border-ink/15 bg-white p-5 sm:p-6">
        <h2 className="text-xl font-bold">최근 기록</h2>
        <p className="mt-2 text-sm text-ink/70">최대 최근 20건, 전송 종류와 처리 상태 및 시각만 표시합니다. 퇴장한 사용자 정보와 메시지 원문은 기록 목록에 표시하지 않습니다.</p>
        {!panel ? <p className="mt-4 rounded-lg bg-[#f4f4f1] p-4 text-sm">연결 및 현재 권한 확인 후 실제 기록이 표시됩니다. 예시 기록은 만들지 않습니다.</p>
          : panel.recent.length === 0 ? <p className="mt-4 rounded-lg bg-[#f4f4f1] p-4 text-sm">확인된 최근 기록 없음</p>
            : <ul className="mt-4 divide-y divide-ink/10" aria-label="최근 퇴장 로그 처리 기록">
              {panel.recent.map((row, index) => <li key={row.created_at + "-" + index} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                <span>{row.kind === "test" ? "Home 가상 테스트" : "멤버 퇴장"} · {statuses[row.status]}</span>
                <span className="text-ink/65">접수 {displayDate(row.created_at)}{row.sent_at && " · 확인 " + displayDate(row.sent_at)} (KST)</span>
              </li>)}
            </ul>}
      </section>
    </div>
  );
}
