import { NextRequest } from "next/server";
import {
  adminJson,
  getAdminConfig,
  missingAdminEnv,
  readSession,
  userAvatarUrl,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Dashboard bootstrap: setup state + signed-in user, if any.
// Reports env var *names* that are missing, never values.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ configured: false, missing: missingAdminEnv(), user: null });
  }
  const user = readSession(req, config)?.user ?? null;
  return adminJson({
    configured: true,
    missing: [],
    user: user
      ? {
          id: user.id,
          username: user.username,
          globalName: user.globalName,
          avatarUrl: userAvatarUrl(user),
        }
      : null,
  });
}
