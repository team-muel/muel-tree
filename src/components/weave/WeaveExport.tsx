"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { appFetch } from "@/lib/app-fetch";
import type { ActivitySession } from "@/components/ActivityLayout";

type Memo = { id: string; content: string; created_at: string };
type Paper = Memo;

function fmtDate(s: string | null): string {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
}


function Card({ accent, label, content, date }: { accent: string; label: string; content: string; date: string }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e7e7ee", borderLeftWidth: 4, borderLeftColor: accent, borderRadius: 8, padding: "10px 12px", marginBottom: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: accent }}>{label}</span>
        <span style={{ fontSize: 10, color: "#9a9aa6" }}>{date}</span>
      </div>
      <div style={{ fontSize: 13, color: "#1c1c24", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{content}</div>
    </div>
  );
}

export function WeaveExport({ session }: { session: ActivitySession }) {
  // Per-credential lifetime prevents an in-flight export response becoming a new session record.
  const [scope, setScope] = useState({ token: session.accessToken, authed: session.hasDiscordAuth, revision: 0 });
  if (scope.token !== session.accessToken || scope.authed !== session.hasDiscordAuth) {
    setScope({ token: session.accessToken, authed: session.hasDiscordAuth, revision: scope.revision + 1 });
  }
  return <AccountExport key={`${session.discordUser?.id ?? ""}:${scope.revision}`} session={session} />;
}

function AccountExport({ session }: { session: ActivitySession }) {
  const { accessToken, hasDiscordAuth, discordUser } = session;
  const [memos, setMemos] = useState<Memo[]>([]);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const authHeader = useMemo(
    () => (accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined),
    [accessToken],
  );

  useEffect(() => {
    if (!hasDiscordAuth || !accessToken) return;
    let alive = true;
    (async () => {
      try {
        const response = await appFetch("/api/weave/export", { headers: authHeader });
        const data = await response.json();
        if (!response.ok) throw new Error(data?.error ?? "내보낼 기록을 불러오지 못했어요.");
        if (!alive) return;
        setMemos(Array.isArray(data.memos) ? data.memos : []);
        setPapers(Array.isArray(data.papers) ? data.papers : []);
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [authHeader, hasDiscordAuth, accessToken]);

  // Capture the same scalar used by the memo dependencies, not the entire session user.
  const username = discordUser?.username;
  const downloadPdf = useCallback(async () => {
    setExporting(true);
    setError(null);
    try {
      const { saveNotePdf } = await import("./note-pdf");
      const entry = (n: Memo) => ({ content: n.content, date: fmtDate(n.created_at) });
      await saveNotePdf(username ?? "나", [
        { title: "받은 롤링페이퍼", color: "#5847a0", entries: papers.map(entry) },
        { title: "내 메모", color: "#246962", entries: memos.map(entry) },
      ]);
    } catch (e) {
      setError("PDF 생성 실패: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExporting(false);
    }
  }, [username, memos, papers]);

  if (!hasDiscordAuth || !accessToken) {
    return <div style={{ padding: 24, color: "#9a9aa6" }}>로그인이 필요해요. Discord에서 열어줘.</div>;
  }
  if (loading) return <div style={{ padding: 24, color: "#9a9aa6" }}>불러오는 중…</div>;

  const empty = memos.length === 0 && papers.length === 0;

  return (
    <div style={{ maxWidth: 800, margin: "0 auto", padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <h1 style={{ fontSize: 16, color: "#e8e8f0", margin: 0 }}>메모와 받은 글 내보내기</h1>
        <button
          type="button"
          onClick={downloadPdf}
          disabled={exporting || empty}
          style={{ fontSize: 13, fontWeight: 600, color: "#fff", background: "#6b6bff", border: "none", borderRadius: 8, padding: "8px 14px", cursor: exporting || empty ? "default" : "pointer", opacity: exporting || empty ? 0.5 : 1 }}
        >
          {exporting ? "PDF 만드는 중…" : "PDF로 저장"}
        </button>
      </div>
      {error ? <div style={{ color: "#d97170", fontSize: 12, marginBottom: 10 }}>{error}</div> : null}

      <p className="mb-4 text-sm text-white/80">내 메모와 받은 롤링페이퍼를 이미지 형식의 PDF로 저장해요. 공유 전 내용을 확인하세요.</p>
      <div style={{ width: "100%", maxWidth: 760, overflowWrap: "anywhere", background: "#ffffff", color: "#1c1c24", padding: 28, boxSizing: "border-box" }}>
        <div style={{ borderBottom: "2px solid #6b6bff", paddingBottom: 10, marginBottom: 16 }}>
          <div style={{ fontSize: 20, fontWeight: 800 }}>내 메모와 받은 롤링페이퍼</div>
          <div style={{ fontSize: 12, color: "#9a9aa6", marginTop: 2 }}>
            {discordUser?.username ?? "나"} · {new Date().toISOString().slice(0, 10)}
          </div>
        </div>

        {empty ? <div style={{ color: "#9a9aa6", fontSize: 13 }}>아직 기록이 없어요.</div> : null}

        {papers.length > 0 ? (
          <section style={{ marginBottom: 18 }}>
            <h2 style={{ fontSize: 14, color: "#3a3a48", margin: "0 0 8px" }}>💌 받은 롤링페이퍼 ({papers.length})</h2>
            {papers.map((p) => <Card key={p.id} accent="#9b87f5" label="롤링페이퍼" content={p.content} date={fmtDate(p.created_at)} />)}
          </section>
        ) : null}

        {memos.length > 0 ? (
          <section>
            <h2 style={{ fontSize: 14, color: "#3a3a48", margin: "0 0 8px" }}>📝 내 메모 ({memos.length})</h2>
            {memos.map((m) => <Card key={m.id} accent="#5fa8a0" label="메모" content={m.content} date={fmtDate(m.created_at)} />)}
          </section>
        ) : null}
      </div>
    </div>
  );
}
