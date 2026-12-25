import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "기록 보존 정책 · 고닥ㆍ집을 원함",
  description: "고닥ㆍ집을 원함 Discord 서버의 대화 기록 보존, 익명 처리, 삭제 요청 안내",
};

const UPDATED = "2026년 12월 25일";
const CONTACT = "fancy2794@gmail.com";

export default function ArchivePolicyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-20 text-ink">
      <p className="text-xs font-semibold uppercase tracking-widest text-ink/45">
        고닥ㆍ집을 원함
      </p>
      <h1 className="mt-3 text-4xl font-bold">기록 보존 정책</h1>
      <p className="mt-2 text-sm text-ink/50">마지막 수정일 {UPDATED}</p>

      <div className="mt-10 space-y-8 text-[15px] leading-relaxed text-ink/80">
        <section>
          <p>
            고닥ㆍ집을 원함은 커뮤니티의 기억과 연속성을 위해 대화 기록을 보존하는 Discord
            서버입니다. 서버에 들어오시면 아래 정책에 동의하신 것으로 봅니다. 이 정책은 이 서버
            하나에만 적용됩니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">1. 보존하는 기록</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>봇이 볼 수 있는 모든 채널의 메시지와 수정 이력. 봇에게 열람 권한이 있는 비공개 채널도 포함됩니다.</li>
            <li>첨부파일의 이름, 형식, 크기와 Discord 링크. 파일 자체의 사본은 현재 보관하지 않습니다.</li>
            <li>서버 개설 이후의 기록 중 Discord에서 불러올 수 있는 과거 메시지.</li>
          </ul>
          <p className="mt-3">
            보존된 뒤 Discord에서 지운 메시지는 보존 기록에서 자동으로 지워지지 않습니다. 보존을
            시작하기 전에 이미 지워진 메시지는 복원할 수 없습니다. 개인 DM과 다른 서버의 대화는
            이 기록에 포함하지 않습니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">2. 보존하는 이유</h2>
          <p className="mt-3">
            지난 대화와 링크를 다시 찾고, 이벤트와 추억을 남기고, 서버 운영을 이어 가기
            위해서입니다. 멤버를 감시하려는 목적이 아닙니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">3. 서버를 나가면</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>기록에 표시되는 이름과 아바타를 가리고 익명 별명(예: <code>former-3f9a</code>)으로 바꿉니다.</li>
            <li>6개월 안에 돌아오면 이름과 아바타를 다시 연결합니다.</li>
            <li>6개월 동안 돌아오지 않으면 이름을 되돌리는 데 필요한 정보를 자동으로 파기합니다.</li>
          </ul>
          <p className="mt-3">
            작성한 메시지는 익명 상태로 남습니다. 메시지 본문에 직접 적힌 이름이나 개인정보는
            자동으로 가려지지 않으니, 지우고 싶다면 삭제를 요청해 주세요.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">4. 삭제 요청</h2>
          <p className="mt-3">
            내가 쓴 메시지의 본문과 수정 이력을 지우고 싶다면{" "}
            <a className="underline" href={`mailto:${CONTACT}`}>{CONTACT}</a>로 서버 이름과 지울
            메시지의 링크를 보내 주세요. 첨부파일 정보도 지우길 원하면 함께 적어 주세요. 비밀번호와
            인증 코드는 보내지 마세요.
          </p>
          <p className="mt-3">
            본문을 지운 뒤에도 메시지가 있었다는 표시와 작성 시각은 남을 수 있습니다.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">5. 보관과 열람</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5">
            <li>기록은 Supabase 데이터베이스에 보관하고, 기록을 저장하는 봇은 Render에서 운영합니다.</li>
            <li>보존 기록은 운영자만 검색할 수 있습니다. 운영자가 AI 도구로 검색하면 찾은 내용이 해당 AI 제공자에게 전달될 수 있습니다.</li>
            <li>기록을 판매하거나 광고에 이용하지 않습니다.</li>
          </ul>
        </section>

        <section>
          <h2 className="text-xl font-bold text-ink">6. 정책 변경</h2>
          <p className="mt-3">
            정책이 바뀌면 이 페이지의 내용과 마지막 수정일을 갱신합니다. Discord에서는{" "}
            <code>/정책</code> 명령으로 확인할 수 있습니다.
          </p>
        </section>
      </div>

      <div className="mt-12 border-t border-ink/10 pt-6 text-sm">
        <Link href="/privacy" className="text-ink/60 underline hover:text-ink">
          Muel, Weave, Gomdori 개인정보 처리방침 보기
        </Link>
      </div>
    </main>
  );
}
