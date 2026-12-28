// Server-only guard shared by admin guild routes: session → login-time guild
// ids → live bot-token check of membership, roles, and permissions.

import { NextRequest, NextResponse } from "next/server";
import {
  AdminBasis,
  AdminConfig,
  AdminSession,
  adminJson,
  botGuildCheck,
  getAdminConfig,
  isSnowflake,
  missingAdminEnv,
  readSession,
} from "@/lib/admin/session";

export type AdminContext = {
  config: AdminConfig;
  session: AdminSession;
  guild: { id: string; name: string; icon: string | null };
  via: AdminBasis;
};

export type GuardResult =
  | { ok: true; context: AdminContext }
  | { ok: false; response: NextResponse };

const refuse = (data: unknown, status: number): GuardResult => ({ ok: false, response: adminJson(data, status) });

export async function requireAdminGuild(req: NextRequest, guildId: string): Promise<GuardResult> {
  const config = getAdminConfig();
  if (!config) return refuse({ error: "admin_not_configured", missing: missingAdminEnv() }, 503);
  if (!isSnowflake(guildId)) return refuse({ error: "invalid_guild" }, 400);

  const session = readSession(req, config);
  if (!session) return refuse({ error: "login_required" }, 401);
  if (!session.guildIds.includes(guildId)) return refuse({ error: "not_guild_admin" }, 403);

  // Checked live on every request, so a removed role or a member who left
  // loses access immediately. The session cookie alone never grants it.
  const check = await botGuildCheck(config, guildId, session.user.id);
  if (check.status === "unavailable") return refuse({ error: "discord_unavailable" }, 502);
  if (check.status === "bot_absent") return refuse({ error: "bot_absent" }, 403);
  if (check.status !== "admin") return refuse({ error: "not_guild_admin" }, 403);
  return { ok: true, context: { config, session, guild: check.guild, via: check.via } };
}
