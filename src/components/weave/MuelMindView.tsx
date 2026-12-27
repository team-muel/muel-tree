"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { appFetch } from "@/lib/app-fetch";
import { OpenActivityLink } from "@/components/OpenActivityLink";
import type { ActivitySession } from "@/components/ActivityLayout";

type Note = { id: string; content: string; created_at: string };
type Panel = "memos" | "dreams" | "papers";
const panels = {
  memos: { label: "내 메모", url: "/api/weave/memo", empty: "첫 메모를 위에 남겨 보세요." },
  papers: { label: "받은 롤링페이퍼", url: "/api/rolling/me", empty: "아직 받은 글이 없어요." },
  dreams: { label: "지난 꿈", url: "/api/dreams/me", empty: "이 계정에 연결된 꿈 기록이 없어요." },
};

export function MuelMindView({ session }: { session: ActivitySession }) {
  const [panel, select] = useState<Panel>("memos");
  // Remount record-local state on a credential change without exposing the token in the key.
  const [scope, setScope] = useState({ token: session.accessToken, revision: 0 });
  if (scope.token !== session.accessToken) setScope({ token: session.accessToken, revision: scope.revision + 1 });
  if (!session.hasDiscordAuth || !session.accessToken) {
    return <main className="mx-auto max-w-xl px-6 py-20 text-white">
      <h1 className="text-3xl font-bold">Weave</h1>
      <p className="my-5">내 기록은 Discord 안에서만 열 수 있어요. Discord에서 Weave를 실행한 뒤 로그인해 주세요.</p>
      <Link href="/privacy" className="underline">개인정보 안내</Link>
    </main>;
  }
  return <main className="mx-auto min-h-full max-w-2xl px-5 py-8 text-[#f5f2ff]">
    <header className="mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-[#c7bcfd]">
        <span className="font-semibold tracking-widest">WEAVE</span>
        <div className="flex flex-wrap gap-3">
          {session.activityContext.guildId && <OpenActivityLink href="/muel/admin/member-left" className="underline underline-offset-4">서버 퇴장 로그 관리</OpenActivityLink>}
          <OpenActivityLink href="/weave/export" className="underline underline-offset-4">PDF 내보내기</OpenActivityLink>
        </div>
      </div>
      <h1 className="mt-4 text-3xl font-bold">내 기록</h1>
      <p className="mt-2 text-sm leading-6 text-[#c8c4d7]">이 계정에 직접 남긴 기록과 받은 글을 볼 수 있어요. 자동 기억과 서버 통계는 잠시 쉬고 있어요. <Link className="underline" href="/privacy">개인정보 안내</Link></p>
    </header>
    <nav aria-label="기록 종류" className="mb-5 flex flex-wrap gap-2">
      {(Object.keys(panels) as Panel[]).map(k => <button key={k} aria-pressed={k === panel} onClick={() => select(k)}
        className="rounded-full border border-white/20 px-4 py-2 text-sm aria-pressed:bg-[#d5cbff] aria-pressed:text-[#201933]">{panels[k].label}</button>)}
    </nav>
    <RecordList key={`${panel}:${session.discordUser?.id ?? ""}:${scope.revision}`} token={session.accessToken} panel={panel} />
  </main>;
}

function RecordList({ token, panel }: { token: string; panel: Panel }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);
  const [target, confirm] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [notice, notify] = useState("");
  const { url, empty } = panels[panel];
  useEffect(() => {
    const abort = new AbortController();
    (async () => {
      const res = await appFetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal, cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data[panel])) throw Error();
      if (!abort.signal.aborted) setNotes(data[panel]);
    })().catch(() => {
      if (!abort.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!abort.signal.aborted) setLoading(false);
    });
    return () => abort.abort();
  }, [token, url, panel, retry]);

  async function remove(id: string) {
    if (removing) return;
    setRemoving(true);
    try {
      const res = await appFetch(url, {
        method: "DELETE", body: JSON.stringify({ id }),
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      });
      if (!res.ok) throw Error();
      setNotes(rows => rows.filter(n => n.id !== id));
      notify("메모를 지웠어요.");
      confirm(null);
    } catch {
      notify("삭제 여부를 확인하지 못했어요. 목록을 다시 열어 주세요.");
    } finally { setRemoving(false); }
  }
  if (loading) return <p role="status">기록을 불러오는 중…</p>;
  if (failed) return <p role="alert">기록을 불러오지 못했어요. <button className="underline" onClick={() => { setLoading(true); setFailed(false); refresh(n => n + 1); }}>다시 시도</button></p>;
  return <>
    {panel === "memos" && <MemoForm token={token} onSaved={note => {
      setNotes(rows => [note, ...rows.filter(n => n.id !== note.id)]);
      notify("메모를 저장했어요.");
    }} />}
    <p role="status" className="my-3 text-sm text-[#cac3ed]">{notice}</p>
    {notes.length === 0 && <p className="py-6 text-center text-sm text-[#c8c4d7]">{empty}</p>}
    <ul className="space-y-3">{notes.map(n => <li key={n.id} className="rounded-xl border border-white/10 bg-[#1b1929] p-4">
      <p className="whitespace-pre-wrap wrap-break-word text-[15px] leading-7">{n.content}</p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-[#bdb7d0]">
        <time dateTime={n.created_at}>{new Date(n.created_at).toLocaleDateString("ko-KR")}</time>
        {panel === "memos" && (target === n.id ? <span className="flex flex-wrap gap-3">
          지우면 되돌릴 수 없어요.
          <button disabled={removing} onClick={() => confirm(null)}>취소</button>
          <button disabled={removing} className="text-rose-300" onClick={() => remove(n.id)}>삭제 확인</button>
        </span> : <button disabled={removing} onClick={() => confirm(n.id)}>삭제</button>)}
      </div>
    </li>)}</ul>
  </>;
}

function MemoForm({ token, onSaved }: { token: string; onSaved: (note: Note) => void }) {
  const [content, edit] = useState("");
  const [agreed, agree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState("");
  const requestId = useRef("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!agreed || busy || content.trim().length < 2) return;
    setBusy(true);
    warn("");
    try {
      requestId.current ||= crypto.randomUUID();
      const res = await appFetch(panels.memos.url, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ id: requestId.current, content, saveToAccount: agreed }),
      });
      const data = await res.json();
      if (!res.ok || !data.memo) throw Error();
      onSaved(data.memo);
      edit("");
      agree(false);
      requestId.current = "";
    } catch {
      warn("저장 여부를 확인하지 못했어요. 같은 내용으로 다시 시도해 주세요.");
    } finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="rounded-2xl bg-[#27223c] p-4">
    <label htmlFor="memo" className="font-semibold">새 메모</label>
    <textarea id="memo" rows={3} maxLength={1000} value={content} disabled={busy}
      onChange={e => { edit(e.target.value); requestId.current = ""; }}
      placeholder="나중에 읽을 책이나 이번 주에 해 보고 싶은 일을 적어 보세요."
      className="mt-3 w-full rounded-lg bg-black/25 p-3 text-sm leading-6 placeholder:text-[#aba6bd]" />
    <p className="mt-1 text-xs leading-5 text-[#c8c4d7]">민감한 정보는 적지 마세요. 메모는 계정에 저장되며, 현재 AI 답변에 자동으로 쓰이지 않아요.</p>
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm">
      <label><input type="checkbox" checked={agreed} disabled={busy} onChange={e => agree(e.target.checked)} /> 이 메모를 내 계정에 저장할게요.</label>
      <button disabled={busy || !agreed || content.trim().length < 2} className="rounded-lg bg-[#d5cbff] px-4 py-2 font-semibold text-[#201933] disabled:opacity-50">{busy ? "저장 중…" : "저장"}</button>
    </div>
    {error && <p role="alert" className="mt-2 text-sm text-rose-300">{error}</p>}
  </form>;
}
