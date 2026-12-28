import { NextRequest } from "next/server";
import {
  adminJson,
  applySessionCookie,
  getAdminConfig,
  missingAdminEnv,
  resolveSession,
  userAvatarUrl,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Dashboard bootstrap: setup state + signed-in admin, if any.
// Reports env var *names* that are missing, never values.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ configured: false, missing: missingAdminEnv(), user: null });
  }
  const resolved = await resolveSession(req, config);
  const user = resolved.session?.user ?? null;
  return applySessionCookie(
    adminJson({
      configured: true,
      missing: [],
      botTokenConfigured: config.botToken !== null,
      user: user
        ? {
            id: user.id,
            username: user.username,
            globalName: user.globalName,
            avatarUrl: userAvatarUrl(user),
          }
        : null,
    }),
    req,
    config,
    resolved,
  );
}
