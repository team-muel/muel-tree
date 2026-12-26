import test from "node:test";
import assert from "node:assert/strict";
import { parsePaymentQuery, activitySearch, parseStoredPosition, parseStoredMap, initialSweep, advanceSweep, initialShake, advanceShake } from "../src/lib/react19-lifecycle";

test("invalid payment query is rejected before a confirmation can be requested", () => {
  for (const raw of ["", "paymentKey=fixture", "paymentKey=fixture&orderId=fixture&amount=0", "paymentKey=fixture&orderId=fixture&amount=-1", "paymentKey=fixture&orderId=fixture&amount=Infinity", "paymentKey=fixture&orderId=fixture&amount=NaN"]) {
    assert.equal(parsePaymentQuery(new URLSearchParams(raw)).ok, false);
  }
  assert.deepEqual(parsePaymentQuery(new URLSearchParams("paymentKey=fixture&orderId=fixture&amount=100")), {
    ok: true, paymentKey: "fixture", orderId: "fixture", amount: 100,
  });
});
test("Discord launch query remains byte-for-byte unchanged; ordinary web query is omitted", () => {
  assert.equal(activitySearch("?frame_id=fixture&instance_id=fixture&extra=%2F"), "?frame_id=fixture&instance_id=fixture&extra=%2F");
  assert.equal(activitySearch("?ordinary=true"), "");
  assert.equal(activitySearch(""), "");
});
test("local position and guess records handle bad or missing saved data", () => {
  assert.equal(parseStoredPosition(null), null);
  assert.equal(parseStoredPosition("broken"), null);
  assert.equal(parseStoredPosition('{"x":"1","y":2}'), null);
  assert.deepEqual(parseStoredPosition('{"x":1,"y":2}'), {x:1,y:2});
  assert.deepEqual(parseStoredMap(null), {});
  assert.deepEqual(parseStoredMap("[]"), {});
  assert.deepEqual(parseStoredMap("broken"), {});
  assert.deepEqual(parseStoredMap('{"fixture":{"role":"angel"}}'), {fixture:{role:"angel"}});
});
test("phase sweep skips initial mount, triggers each real change or replay and keeps unknown statuses inert", () => {
  let s = initialSweep("day", 0, true);
  assert.equal(s.sweep, null);
  s = advanceSweep(s, "night", 0, true);
  assert.deepEqual(s.sweep, {key:1,status:"night"});
  s = advanceSweep(s, "night", 1, true);
  assert.deepEqual(s.sweep, {key:2,status:"night"});
  s = advanceSweep(s, "unknown", 1, false);
  assert.deepEqual(s.sweep, {key:2,status:"night"});
  s = advanceSweep(s, "day", 1, true);
  assert.deepEqual(s.sweep, {key:3,status:"day"});
});
test("token shake is activated by new stamps or rising ready, not initial readiness", () => {
  let s = initialShake(false, false, true);
  assert.equal(s.active, false);
  s = advanceShake(s, false, false, false);
  assert.equal(s.revision, 0);
  s = advanceShake(s, false, false, true);
  assert.equal(s.active, true);
  assert.equal(s.revision, 1);
  s = advanceShake({...s,active:false}, true, false, true);
  assert.equal(s.revision, 2);
  assert.equal(s.active, true);
});
