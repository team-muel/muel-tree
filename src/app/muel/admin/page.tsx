import type { Metadata } from "next";
import Link from "next/link";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = {
  title: "Muel 관리 | Muel Tree",
  description: "Muel 서버 관리 연결 안내",
  robots: { index: false, follow: false },
};

const sections = [
  { n: "01", title: "서버 개요", detail: "연결 상태와 운영 요약" },
  { n: "02", title: "YouTube 전달", detail: "구독 및 전달 성공·실패·확인 필요 상태" },
  { n: "03", title: "반복 공지", detail: "등록·활성 상태와 게시 일정" },
  { n: "04", title: "오늘의 질문 · 환영", detail: "기능별 설정 여부와 운영 상태" },
  { n: "05", title: "명령 · 알림", detail: "지원 명령, 운영 경고 및 권한 안내" },
  { n: "06", title: "개인정보 보호", detail: "제한 모드 및 데이터 처리 범위" },
  { n: "07", title: "멤버 퇴장", detail: "퇴장 카드 문구·표시 항목·가상 미리보기", href: "/muel/admin/member-left" },
];
const commands = [
  { name: "/반복공지", detail: "서버 관리 권한이 필요합니다." },
  { name: "/환영", detail: "서버 관리 권한이 필요합니다." },
  { name: "/오늘의질문", detail: "설정 변경은 서버 관리 권한이 필요합니다." },
  { name: "/구독", detail: "Discord에서 수신 범위를 설정합니다." },
];

export default function MuelAdminPage() {
  return (
    <main className="min-h-dvh bg-[#f8f8f4] text-ink">
      <header className="border-b border-ink/10 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-5 sm:px-8">
          <Link href="/" className="text-lg font-bold tracking-tight">Muel<span className="ml-2 text-xs font-normal text-ink/55">/ Tree</span></Link>
          <Link href="/" className="rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold transition hover:bg-ink/5">홈으로 돌아가기</Link>
        </div>
      </header>
      <div className="mx-auto max-w-6xl px-5 pb-16 pt-8 sm:px-8 sm:pt-12">
        <section aria-labelledby="panel-title" className="mb-5 flex flex-wrap items-center justify-between gap-4 rounded-3xl border border-ink/15 bg-white p-6 sm:px-10">
          <div>
            <h2 id="panel-title" className="text-xl font-bold">서버 관리 패널 접속 안내</h2>
            <p className="mt-1 text-sm leading-relaxed text-ink/75">환영 인사와 오늘의 질문은 로그인·권한 확인 후 이용할 수 있도록 준비했어요. 반복 공지 웹 편집은 별도 전환 전까지 준비 중이에요.</p>
          </div>
          <Link href="/admin" className="rounded-full bg-ink px-6 py-3 text-sm font-semibold text-white transition hover:bg-ink/80">관리 패널 열기</Link>
        </section>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
          <section aria-labelledby="admin-title" className="rounded-3xl bg-linear-to-br from-[#a2e61d] to-[#ffde90] p-7 sm:p-10">
            <p className="text-xs font-semibold uppercase tracking-widest text-ink/65">Management / Preview</p>
            <h1 id="admin-title" className="mt-6 text-5xl font-bold leading-[0.95] tracking-tight sm:text-7xl">Muel 관리</h1>
            <p className="mt-6 max-w-md text-base leading-relaxed text-ink/80">서버 운영을 한곳에서 살펴보는 관리 공간입니다. 이 화면은 접속 안내와 구성을 확인하는 준비 버전입니다.</p>
          </section>
          <section aria-labelledby="access-title" className="flex flex-col justify-between rounded-3xl border border-ink/15 bg-white p-7 sm:p-10">
            <div>
              <span className="inline-flex rounded-full bg-ink/8 px-3 py-1 text-xs font-semibold">이 화면은 안내 전용</span>
              <h2 id="access-title" className="mt-5 text-2xl font-bold leading-tight">관리 권한 확인 필요</h2>
              <p className="mt-3 text-sm leading-relaxed text-ink/75">Discord 계정 확인만으로 서버 관리자 권한이 증명되지는 않습니다. 이 안내 화면에서는 서버 목록과 운영 기록을 조회하거나 설정을 변경하지 않습니다. 실제 권한과 이용 가능 상태는 관리 패널에서 확인해 주세요.</p>
            </div>
            <p className="mt-8 border-t border-ink/10 pt-4 text-xs leading-relaxed text-ink/65">이 화면: 실시간 데이터 없음 · 관리 토큰 요청 없음 · 설정 변경 없음</p>
          </section>
        </div>
        <section aria-labelledby="modules-title" className="mt-12">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 id="modules-title" className="text-2xl font-bold tracking-tight sm:text-3xl">관리 공간 구성</h2>
            <p className="text-sm text-ink/65">연결 후 제공할 영역 · 현재 미연동</p>
          </div>
          <ul className="mt-4 grid gap-px overflow-hidden rounded-2xl border border-ink/15 bg-ink/10 sm:grid-cols-2 lg:grid-cols-3">
            {sections.map(item=>(
              <li key={item.n} className="bg-white p-5 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                  <span className="text-xs font-semibold tabular-nums text-ink/55">{item.n}</span>
                  <span className="rounded-full border border-ink/15 px-3 py-1 text-xs font-medium text-ink/65">조회 잠금</span>
                </div>
                <h3 className="mt-6 text-lg font-bold">{item.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ink/65">{item.detail}</p>
                {item.href && <Link href={item.href} className="mt-4 inline-flex rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold hover:bg-ink/5">퇴장 모듈 열기</Link>}
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="commands-title" className="mt-10 rounded-2xl border border-ink/15 bg-white p-6 sm:p-8">
          <h2 id="commands-title" className="text-xl font-bold">지금은 Discord에서 관리하세요</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink/70">서버 안에서 아래 명령을 실행할 수 있습니다. 실제 권한 확인과 변경은 기존 Discord 명령이 처리합니다.</p>
          <dl className="mt-4 divide-y divide-ink/10">
            {commands.map(c=>(
              <div key={c.name} className="grid gap-1 py-3 sm:grid-cols-[9rem_1fr] sm:gap-4">
                <dt className="font-semibold">{c.name}</dt><dd className="text-sm text-ink/70">{c.detail}</dd>
              </div>
            ))}
          </dl>
          <Link href="/privacy" className="mt-5 inline-flex rounded-full border border-ink/20 px-4 py-2 text-sm font-semibold transition hover:bg-ink/5">개인정보 처리방침 보기</Link>
        </section>
      </div>
    </main>
  );
}
