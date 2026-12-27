import type { NextRequest } from "next/server";
import { lockedMuelAdminOverview } from "@/lib/muel-admin-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export function GET(req: NextRequest) {
  // Deliberately ignore all client claims until trusted authorization is wired.
  void req;
  return lockedMuelAdminOverview();
}
