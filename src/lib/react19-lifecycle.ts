// Pure transition helpers shared by React 19 migration and deterministic tests.
// No credentials, side effects, browser state or real service calls.
type QueryReader = { get: (key: string) => string | null };
export function parsePaymentQuery(query: QueryReader):
  { ok: true; paymentKey: string; orderId: string; amount: number } | { ok: false; error: string } {
  const paymentKey = query.get("paymentKey");
  const orderId = query.get("orderId");
  const amountStr = query.get("amount");
  if (!paymentKey || !orderId || !amountStr) return { ok: false, error: "결제 정보가 올바르지 않습니다." };
  const amount = Number(amountStr);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "결제 금액이 올바르지 않습니다." };
  return { ok: true, paymentKey, orderId, amount };
}

export function activitySearch(search: string): string {
  return search && (search.includes("frame_id") || search.includes("instance_id")) ? search : "";
}

export type Position = { x: number; y: number };
export function parseStoredPosition(raw: string | null): Position | null {
  if (raw === null) return null;
  try {
    const p = JSON.parse(raw);
    return typeof p?.x === "number" && typeof p?.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y)
      ? { x: p.x, y: p.y } : null;
  } catch { return null; }
}
export function parseStoredMap<T>(raw: string | null): Record<string, T> {
  if (raw === null) return {};
  try {
    const p = JSON.parse(raw);
    return p && typeof p === "object" && !Array.isArray(p) ? p : {};
  } catch { return {}; }
}

type SweepState = { status: string; demoTrigger: number | undefined; revision: number; sweep: { key: number; status: string } | null };
export function initialSweep(status: string, demoTrigger: number | undefined, known: boolean): SweepState {
  const revision = demoTrigger && known ? 1 : 0;
  return { status, demoTrigger, revision, sweep: revision ? { key: revision, status } : null };
}
export function advanceSweep(previous: SweepState, status: string, demoTrigger: number | undefined, known: boolean): SweepState {
  const trigger = known && (previous.status !== status || (previous.demoTrigger !== demoTrigger && Boolean(demoTrigger)));
  const revision = previous.revision + (trigger ? 1 : 0);
  return { status, demoTrigger, revision, sweep: trigger ? { key: revision, status } : previous.sweep };
}

type ShakeState = { voted: boolean; suspicion: boolean; ready: boolean; active: boolean; revision: number };
export function initialShake(voted: boolean, suspicion: boolean, ready: boolean): ShakeState {
  const active = voted || suspicion;
  return { voted, suspicion, ready, active, revision: active ? 1 : 0 };
}
export function advanceShake(previous: ShakeState, voted: boolean, suspicion: boolean, ready: boolean): ShakeState {
  const trigger = ((previous.voted !== voted || previous.suspicion !== suspicion) && (voted || suspicion)) || (!previous.ready && ready);
  return { voted, suspicion, ready, active: trigger || previous.active, revision: previous.revision + (trigger ? 1 : 0) };
}
