import type { Metadata } from "next";
import Link from "next/link";
import MemberLeftPanel from "./MemberLeftPanel";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = {
  title: "퇴장 메시지 | Muel 관리",
  description: "Muel 퇴장 메시지 설정 및 가상 미리보기",
  robots: { index: false, follow: false },
};

export default function MemberLeftPage() {
  return (
    <main className="min-h-dvh bg-[#f8f8f4] text-ink">
      <header className="border-b border-ink/10 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-8">
          <Link href="/" className="text-lg font-bold tracking-tight">Muel<span className="ml-2 text-xs font-normal text-ink/55">/ Tree</span></Link>
          <Link href="/muel/admin" className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold transition hover:bg-ink/5">관리 공간으로</Link>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-5 pb-16 pt-8 sm:px-8 sm:pt-12">
        <section className="mb-6 rounded-3xl bg-linear-to-br from-[#a2e61d] to-[#ffde90] p-7 sm:p-10">
          <p className="text-xs font-semibold uppercase tracking-widest text-ink/65">Management / Member Left</p>
          <h1 className="mt-5 text-4xl font-bold leading-tight tracking-tight sm:text-6xl">멤버 퇴장</h1>
          <p className="mt-3 max-w-xl text-base leading-relaxed text-ink/80">퇴장 메시지는 한 카드에. Muel의 운영 디자인을 유지하며 표시 항목과 문구를 조정합니다.</p>
        </section>
        <MemberLeftPanel />
      </div>
    </main>
  );
}
