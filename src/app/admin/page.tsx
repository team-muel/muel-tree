import { Suspense } from "react";
import type { Metadata } from "next";
import { AdminPanel } from "@/components/admin/AdminPanel";

export const metadata: Metadata = {
  title: "Muel 관리 패널",
  description: "Discord 로그인으로 서버 모듈 설정을 관리합니다.",
  robots: { index: false, follow: false },
};

// Web dashboard (Dyno/Kamibot style), separate from the Discord Activity
// surface: /admin → Discord OAuth (PKCE) → server selection → module
// settings. See docs/admin-discord-login.md.
export default function AdminPage() {
  return (
    <Suspense fallback={null}>
      <AdminPanel />
    </Suspense>
  );
}
