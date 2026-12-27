import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";

const base = "http://127.0.0.1:3015";
const browser = await chromium.launch({ headless: true });
await mkdir("member-left-browser-evidence", { recursive: true });
try {
  for (const [width,height] of [[1280,960],[360,780]]) {
    const page = await browser.newPage({ viewport:{width,height}, deviceScaleFactor:1 });
    const errors = [], external = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (/^https?:/.test(request.url()) && !request.url().startsWith(base)) external.push(request.url());
    });
    await page.goto(base+"/muel/admin", { waitUntil:"networkidle" });
    const entry = page.getByRole("link",{name:"퇴장 모듈 열기"});
    await entry.focus();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/muel/admin/member-left");
    await page.getByRole("heading",{name:"멤버 퇴장",exact:true}).waitFor();
    assert.equal(await page.getByText("잠금 · 로컬 예시").count(),1);
    assert.equal(await page.getByRole("button",{name:"설정 저장 · 연결 필요"}).isDisabled(),true);
    assert.equal(await page.getByRole("button",{name:/테스트 전송 · Home 권한 필요/}).isDisabled(),true);
    assert.equal(await page.getByText("연결 및 현재 권한 확인 후 실제 기록이 표시됩니다. 예시 기록은 만들지 않습니다.").count(),1);
    const template=page.getByLabel("함께 보낼 문구");
    await template.fill("{user} / {server} / {memberCount}");
    assert.equal(await page.getByText("@샘플 사용자 / 예시 서버 / 128",{exact:true}).count(),1);
    await template.fill("{unapproved}");
    assert.equal(await template.getAttribute("aria-invalid"),"true");
    await template.fill("{user} / {server} / {memberCount}");
    await page.getByRole("checkbox",{name:"퇴장 로그 활성화"}).check();
    assert.equal(await page.getByText("두 확인 항목이 모두 필요합니다.").count(),1);
    await page.getByRole("checkbox",{name:"Dyno 멤버 퇴장 로그 끔 확인"}).check();
    await page.getByRole("checkbox",{name:"알로항 멤버 퇴장 로그 끔 확인"}).check();
    assert.equal(await page.getByText("두 확인 항목이 모두 필요합니다.").count(),0);
    await page.getByLabel("전송 채널").selectOption("100000000000000002");
    await page.getByRole("checkbox",{name:"서버 닉네임"}).uncheck();
    const card=page.getByRole("article",{name:"퇴장 카드 미리보기"});
    assert.equal(await card.getByText("서버 닉네임",{exact:true}).count(),0);
    await page.getByRole("checkbox",{name:"프로필 배너"}).uncheck();
    assert.equal(await card.getByRole("img",{name:"가상 배너 미리보기"}).count(),0);
    await page.getByRole("checkbox",{name:"봇 퇴장 예시"}).check();
    await card.getByRole("heading",{name:"봇 퇴장"}).waitFor();
    await page.getByRole("button",{name:"Discord Activity에서 관리 연결"}).click();
    await page.getByText("일반 웹에서는 아직 관리 세션을 연결할 수 없습니다.",{exact:false}).waitFor();
    assert.equal(await page.getByRole("button",{name:"설정 저장 · 연결 필요"}).isDisabled(),true);
    assert.equal(await page.getByRole("button",{name:/테스트 전송 · Home 권한 필요/}).isDisabled(),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,"horizontal overflow");
    const allMeta=await page.locator('meta[name="robots"]').getAttribute("content");
    assert.match(allMeta??"",/noindex/);
    assert.deepEqual(external,[],"preview must not call Discord, Supabase, AI or other external origin");
    assert.deepEqual(errors,[]);
    const locked=await page.request.get(base+"/api/muel/admin/member-left?guild=100000000000000002",{
      headers:{authorization:"Bearer synthetic-forged"},
    });
    assert.equal(locked.status(),403);
    assert.equal(locked.headers()["cache-control"],"private, no-store");
    assert.equal((await locked.json()).code,"management_locked");
    await page.screenshot({ path:`member-left-browser-evidence/${width}.png`,fullPage:true });
    console.log(`PASS ${width}x${height}: keyboard route, synthetic editable preview, no write/send, no external requests, exact locked GET`);
    await page.close();
  }
  console.log("Synthetic preview only; no live Home/Discord authorization or delivery tested.");
} finally { await browser.close(); }
