import { NextRequest } from "next/server";
import { adminJson, clearSessionCookie, isSameOrigin } from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// No Discord token is kept, so there is nothing to revoke.
export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const res = adminJson({ ok: true });
  clearSessionCookie(res, req);
  return res;
}
