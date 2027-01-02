import { Suspense } from "react";
import type { Metadata } from "next";
import { AdminPanel } from "@/components/admin/AdminPanel";

export const metadata: Metadata = {
  title: "Muel 관리 패널",
  description: "Discord로 로그인해 내 서버의 Muel 설정을 바꿉니다.",
  robots: { index: false, follow: false },
};

// Web dashboard (Dyno/Kamibot style), separate from the Discord Activity
// surface: /admin → Discord OAuth (PKCE) → server selection → the
// settings muel-bot reads (welcome, question of the day, announcements). See docs/admin-discord-login.md.
export default function AdminPage() {
  return (
    <Suspense fallback={null}>
      <AdminPanel />
    </Suspense>
  );
}
