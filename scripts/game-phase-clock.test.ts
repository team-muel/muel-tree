import test from "node:test";
import assert from "node:assert/strict";
import { phaseCountdown, noteServerTime, resetServerTime, serverOffsetMs, overdueRefetchDelayMs } from "../src/lib/game/phase-clock";
import { aiMark, mercenaryCapacity } from "../src/lib/game/ai-mark";
test("server deadline only yields display states", () => {
  assert.deepEqual(phaseCountdown(10000, 9000, 0), { stage: "running", leftSec: 1 });
  assert.deepEqual(phaseCountdown(10000, 10000, 0), { stage: "closing", leftSec: 0 });
  assert.deepEqual(phaseCountdown(10000, 15000, 0), { stage: "waiting", leftSec: 0 });
});
test("clock chooses least delayed sample and ignores invalid time", () => {
  resetServerTime();
  noteServerTime("bad", 0);
  noteServerTime(new Date(5000).toISOString(), 1000);
  noteServerTime(new Date(6000).toISOString(), 3500);
  assert.equal(serverOffsetMs(), 4000);
  assert.deepEqual(phaseCountdown(6000, 2000), { stage: "closing", leftSec: 0 });
  resetServerTime();
  assert.equal(serverOffsetMs(), 0);
});
test("overdue read-only refresh backs off after five attempts", () => {
  assert.deepEqual(Array.from({length: 7}, (_, i) => overdueRefetchDelayMs(i)), [3000,3000,3000,3000,3000,15000,15000]);
});
test("mercenary marks are numbered and distinct", () => {
  const marks = Array.from({length: 11}, (_, i) => aiMark("용병 " + (i + 1)));
  assert.deepEqual(marks.map(m => m.glyph), Array.from({length: 11}, (_, i) => String(i+1)));
  assert.equal(new Set(marks.map(m => m.bg)).size, 11);
});

test("solo and multi-human caps mirror server contract", () => {
  assert.equal(mercenaryCapacity(1, 0, 12), 11);
  assert.equal(mercenaryCapacity(2, 0, 12), 3);
  assert.equal(mercenaryCapacity(5, 3, 12), 0);
  assert.equal(mercenaryCapacity(12, 11, 12), 0);
  assert.equal(mercenaryCapacity(7, 6, 12), 5);
  assert.equal(mercenaryCapacity(0, 0, 12), 0);
});

// An inconclusive resolution is not proof of no existing match. Only a
// successful null response may enter the listing/bootstrap branch.
test("boot resolver errors cannot bypass the membership check into the lobby", async () => {
  const { readFile } = await import("node:fs/promises");
  const page = await readFile("src/app/(activities)/game/page.tsx", "utf8");
  const boot = page.split("async function bootGame()")[1].split("bootGame();")[0];
  assert.match(boot, /if \(!channelId\)/);
  assert.match(boot, /resolveMatch\(\s*\{ discordChannelId: channelId, instanceId \}/);
  assert.match(boot, /if \(existing\) \{[\s\S]*setBoot\(\{ status: "ready" \}\);[\s\S]*else \{[\s\S]*await listMatches\(/);
  assert.match(boot, /catch \(error\) \{[\s\S]*status: "error"/);
  const errorUI = page.split('if (boot.status === "error")')[1].split('if (boot.status === "landing")')[0];
  assert.match(errorUI, /다시 시도/);
  assert.match(errorUI, /setRetryNonce/);
  assert.doesNotMatch(errorUI, /returnToLanding|createGame|joinGame|로비 목록으로/);
});

import { readFileSync } from "node:fs";
test("AI dialogue toggle sends explicit false and only host controls it", () => {
  const source=readFileSync("src/lib/game/api.ts","utf8");
  const lobby=readFileSync("src/components/game/LobbyPhase.tsx","utf8");
  assert.match(source,/if \(settings.aiDialogue !== undefined\) patch.aiDialogue = settings.aiDialogue/);
  assert.match(lobby,/!isHost \|\| dialoguePending/);
  assert.match(lobby,/role="switch" aria-label="AI 용병 대화" aria-checked=\{aiDialogue\}/);
  assert.match(lobby,/match.settings.aiDialogue === undefined \|\| match.settings.aiDialogue === true/);
});
