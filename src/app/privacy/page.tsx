import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "개인정보 처리방침 · Muel, Weave, Gomdori",
  description: "Muel, Weave 및 Gomdori의 정보 처리와 내 기록 관리 방법",
};

const UPDATED = "2027년 1월 2일";
const CONTACT = "fancy2794@gmail.com";

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-20 text-ink">
      <p className="text-xs font-semibold uppercase tracking-widest text-ink/45">
        Team Muel
      </p>
      <h1 className="mt-3 text-4xl font-bold">개인정보 처리방침</h1>
      <p className="mt-2 text-sm text-ink/50">마지막 수정일 {UPDATED}</p>

      <div className="mt-10 space-y-8 text-[15px] leading-relaxed text-ink/80">
        <section aria-labelledby="muel">
          <h2 id="muel" className="text-2xl font-bold text-ink">Muel과 Weave</h2>
          <p className="mt-3">Discord에서 멘션, 답장, DM, !muel 또는 /muel로 직접 질문하면 현재 질문의 텍스트가 답변 생성을 위해 설정된 AI 제공자에게 전달될 수 있습니다. 질문에 민감한 내용이나 다른 사람의 개인정보를 넣지 마세요.</p>
          <p className="mt-3">Muel과의 1:1 DM에서는 이어지는 대화를 이해하기 위해 최근 대화를 짧게 기억합니다. 대화 원문은 봇 서버의 메모리에만 최대 6시간 두며 데이터베이스에는 저장하지 않습니다. 재시작해도 대화를 이어 갈 수 있도록 요약은 계정 ID, 요약에 쓰인 메시지의 ID와 함께 Supabase에 최대 72시간 저장한 뒤 자동으로 삭제합니다. 봇이 재시작한 뒤 다시 대화하면 해당 DM의 최근 6시간 대화를 Discord에서 다시 읽고, 삭제되거나 수정된 메시지가 있는지 확인하기 위해 최근 메시지 100개를 조회할 수 있습니다. 기억하는 대화와 요약은 답변과 요약을 만들 때 위 AI 제공자에게 전달됩니다. 서버 채널에서는 현재 질문만 사용합니다.</p>
          <p className="mt-3">이 기능은 기본으로 켜져 있으며 각자 끌 수 있습니다. DM에 “맥락 보기”, “맥락 지우기”, “맥락 끄기”, “맥락 켜기”라고 보내면 확인하거나 지우거나 끄고 켤 수 있습니다. 끈 상태와 지운 시각은 계정 ID와 함께 Supabase에 저장합니다. 지우거나 끄면 저장된 요약도 함께 삭제합니다. 삭제된 요약은 Supabase의 일일 백업에 최대 7일 더 남을 수 있습니다. 지우거나 꺼도 Discord에 남은 메시지와 AI 제공자에게 이미 전달된 내용은 삭제되지 않습니다.</p>
          <p className="mt-3">일반 서버의 자동 대화 분석과 장기 기억 생성, Weave의 서버 통계 및 자동 기억 교정은 중단했습니다. 운영자 전용 기록 보존 서버에서는 별도로 메시지와 첨부를 보관할 수 있습니다. 자세한 내용은 <Link href="/privacy/archive" className="underline">기록 보존 정책</Link>에서 확인하세요.</p>
          <p className="mt-3">Weave는 Discord 로그인으로 본인을 확인합니다. 직접 저장한 메모는 계정 ID와 함께 Supabase에 보관하며 /메모 또는 Weave에서 지울 수 있습니다. 받은 롤링페이퍼와 기존 꿈 기록도 본인 계정에서 확인할 수 있습니다. PDF에는 메모와 받은 글만 들어갑니다.</p>
          <p className="mt-3">구독은 알림을 보낼 채널 또는 DM과 구독 대상을 저장합니다. /구독에서 해제할 수 있습니다. 봇은 Render에서, 웹은 Vercel에서 운영합니다.</p>
          <p className="mt-3">Muel 관리 패널은 Discord 로그인으로 내 프로필과 서버 목록을 받아, Muel이 있는 서버의 관리자인지 확인합니다. 관리자로 확인되면 계정 ID, 표시 이름, 아바타와 로그인 토큰을 암호화해 Supabase에 최대 30분 보관하고, 로그아웃하거나 만료되면 지웁니다. 서버 목록은 저장하지 않으며, 관리자로 확인되지 않으면 로그인 정보도 저장하지 않습니다. 패널에서 바꾼 환영 인사, 오늘의 질문, 반복 공지 설정은 바꾼 사람의 계정 ID와 함께 보관합니다.</p>
          <p className="mt-3">기능 중단만으로 이전 기록이 삭제되지는 않습니다. 과거 자동 기억을 포함해 열람·정정·삭제를 요청하려면 <a className="underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>로 서비스명과 요청 종류를 알려 주세요. 비밀번호와 인증 코드는 보내지 마세요.</p>
        </section>
        <section className="border-t border-ink/10 pt-8">
          <h2 className="mb-3 text-2xl font-bold text-ink">Gomdori 마피아</h2>
          <p>
            Gomdori(이하 &quot;서비스&quot;)는 Discord 음성 채널에서 즐기는 마피아 추리 게임
            액티비티입니다. 본 방침은 서비스가 어떤 정보를 수집하고 어떻게 이용·보관하는지를
            설명합니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">1. 수집하는 정보</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>
              <strong>Discord 계정 정보</strong> — Discord OAuth2 <code>identify</code> 범위로
              제공되는 사용자 ID, 사용자명/표시 이름, 아바타 이미지.
            </li>
            <li>
              <strong>게임 플레이 데이터</strong> — 매치 참가 기록, 역할·행동·생존 상태,
              게임 내 채팅 메시지, 접속 시각(presence).
            </li>
          </ul>
          <p className="mt-3">
            서비스는 이메일, 비밀번호, 결제 정보, Discord 메시지 내역 등 위에 명시되지 않은
            정보는 수집하지 않습니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">2. 이용 목적</h2>
          <p className="mt-3">
            수집한 정보는 오직 게임 진행을 위해 사용됩니다 — 플레이어 식별·표시, 매치 상태
            동기화, 역할·행동 처리, 게임 내 채팅 전달. 광고 및 제3자 판매 목적으로 사용하지
            않습니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">3. 보관 및 위탁(제3자 처리)</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>
              <strong>Supabase</strong> — 게임 데이터베이스 및 백엔드 호스팅.
            </li>
            <li>
              <strong>Vercel</strong> — 웹 애플리케이션 호스팅.
            </li>
            <li>
              <strong>AI 용병 기능</strong> — AI 플레이어를 초대한 매치에서는 해당 매치의 공개
              게임 채팅 일부가 AI 응답 생성을 위해 AI 제공자(OpenAI, Google, Anthropic)로
              전송될 수 있습니다. 개인 식별 목적의 전송은 아닙니다.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">4. 보관 기간 및 삭제</h2>
          <p className="mt-3">
            게임 데이터는 서비스 운영에 필요한 합리적 기간 동안 보관되며, 종료된 매치 데이터는
            주기적으로 정리됩니다. 본인 데이터의 열람 또는 삭제를 원하시면 아래 연락처로 요청해
            주세요.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">5. 연령 제한</h2>
          <p className="mt-3">
            서비스는 Discord 서비스 약관에 따라 만 13세 이상(거주 지역에서 더 높은 연령을
            규정하는 경우 그 연령) 사용자를 대상으로 합니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">6. 이용자의 권리</h2>
          <p className="mt-3">
            이용자는 자신의 데이터에 대한 열람·정정·삭제를 요청할 수 있습니다. Discord에서 앱
            연동을 해제하면 이후 정보 수집이 중단됩니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">7. 방침 변경 및 연락처</h2>
          <p className="mt-3">
            본 방침은 변경될 수 있으며, 변경 시 본 페이지의 시행일이 갱신됩니다. 문의:{" "}
            <a className="underline" href={`mailto:${CONTACT}`}>
              {CONTACT}
            </a>
            .
          </p>
        </section>
      </div>

      <div className="mt-12 border-t border-ink/10 pt-6 text-sm">
        <Link href="/terms" className="text-ink/60 underline hover:text-ink">
          이용약관 보기
        </Link>
      </div>
    </main>
  );
}
