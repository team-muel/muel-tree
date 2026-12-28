import { NextRequest } from "next/server";
import {
  adminJson,
  clearSessionCookie,
  getAdminConfig,
  isSameOrigin,
  resolveSession,
  revokeToken,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const config = getAdminConfig();
  const res = adminJson({ ok: true });
  if (config) {
    const { session } = await resolveSession(req, config);
    if (session) {
      // Best-effort revocation; the sealed cookie is cleared regardless.
      await revokeToken(config, session.refreshToken ?? session.accessToken);
    }
    clearSessionCookie(res, req);
  }
  return res;
}
