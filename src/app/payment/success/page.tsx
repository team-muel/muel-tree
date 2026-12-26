"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { parsePaymentQuery } from "@/lib/react19-lifecycle";

type ConfirmState = "confirming" | "success" | "error";

function PaymentSuccessContent() {
  const searchParams = useSearchParams();
  const queryKey = searchParams.toString();
  const validation = parsePaymentQuery(searchParams);
  const [result, setResult] = useState<{ queryKey: string; state: "success" | "error"; errorMsg: string | null } | null>(null);
  const matching = result?.queryKey === queryKey ? result : null;
  const state: ConfirmState = validation.ok ? matching?.state ?? "confirming" : "error";
  const errorMsg = validation.ok ? matching?.errorMsg ?? null : validation.error;

  useEffect(() => {
    const data = parsePaymentQuery(searchParams);
    if (!data.ok) return;
    let active = true;
    const { paymentKey, orderId, amount } = data;

    fetch("/api/payments/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentKey, orderId, amount }),
    })
      .then(async (res) => {
        const body = await res.json();
        if (!active) return;
        if (res.ok && body.ok) {
          setResult({ queryKey, state: "success", errorMsg: null });
        } else {
          setResult({ queryKey, state: "error", errorMsg: body.error ?? "결제 승인에 실패했습니다." });
        }
      })
      .catch(() => {
        if (active) setResult({ queryKey, state: "error", errorMsg: "서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요." });
      });

    // Do not display an older confirmation result after query change or unmount.
    return () => { active = false; };
  }, [queryKey, searchParams]);

  return (
    <main className="min-h-screen bg-[#070712] flex flex-col items-center justify-center gap-3">
      {state === "confirming" && (
        <>
          <div className="text-3xl animate-pulse">☕</div>
          <p className="text-white/40 text-sm">결제를 확인하고 있어요...</p>
        </>
      )}

      {state === "success" && (
        <>
          <p className="text-white/60 text-lg font-light">감사합니다 ☕</p>
          <p className="text-white/25 text-sm">세계수에 온기를 더해주셨습니다.</p>
        </>
      )}

      {state === "error" && (
        <>
          <p className="text-red-400/60 text-sm font-light">
            {errorMsg ?? "결제 처리 중 문제가 발생했습니다."}
          </p>
        </>
      )}

      <Link
        href="/weave"
        className="mt-6 text-white/20 text-xs hover:text-white/40 transition-colors"
      >
        돌아가기 →
      </Link>
    </main>
  );
}

export default function PaymentSuccess() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen bg-[#070712] flex flex-col items-center justify-center gap-3">
          <div className="text-3xl animate-pulse">☕</div>
          <p className="text-white/40 text-sm">결제를 확인하고 있어요...</p>
        </main>
      }
    >
      <PaymentSuccessContent />
    </Suspense>
  );
}
