// Server-only guard shared by admin guild routes: session → live guild
// list → admin gate → optional bot-token member/role re-check.

import { NextRequest, NextResponse } from "next/server";
import {
  AdminConfig,
  AdminSession,
  BotGuildCheck,
  PartialGuild,
  adminJson,
  adminVia,
  applySessionCookie,
  botGuildCheck,
  fetchUserGuilds,
  getAdminConfig,
  isGuildAdmin,
  isSnowflake,
  missingAdminEnv,
  resolveSession,
} from "@/lib/admin/session";

export type AdminContext = {
  config: AdminConfig;
  session: AdminSession;
  guild: PartialGuild;
  via: "owner" | "administrator" | "manage_guild";
  bot: BotGuildCheck;
  /** Apply any session-cookie refresh/clear to the final response. */
  finish: (res: NextResponse) => NextResponse;
};

export type GuardResult =
  | { ok: true; context: AdminContext }
  | { ok: false; response: NextResponse };

export async function requireAdminGuild(req: NextRequest, guildId: string): Promise<GuardResult> {
  const config = getAdminConfig();
  if (!config) {
    return {
      ok: false,
      response: adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503),
    };
  }
  if (!isSnowflake(guildId)) {
    return { ok: false, response: adminJson({ error: "invalid_guild" }, 400) };
  }

  const resolved = await resolveSession(req, config);
  const finish = (res: NextResponse) => applySessionCookie(res, req, config, resolved);
  if (!resolved.session) {
    return { ok: false, response: finish(adminJson({ error: "login_required" }, 401)) };
  }
  const session = resolved.session;

  // The guild list is fetched live on every request, so a revoked role or
  // a guild the user left stops passing the gate immediately — the session
  // cookie alone never grants admin rights.
  const guilds = await fetchUserGuilds(session.accessToken);
  if (!guilds) {
    return { ok: false, response: finish(adminJson({ error: "discord_unavailable" }, 502)) };
  }
  const guild = guilds.find((g) => g.id === guildId);
  const via = guild ? adminVia(guild) : null;
  if (!guild || !via || !isGuildAdmin(guild)) {
    return { ok: false, response: finish(adminJson({ error: "not_guild_admin" }, 403)) };
  }

  const bot = await botGuildCheck(config, guildId, session.user.id);
  if (bot.status === "verified" && !bot.computedAdmin) {
    // Live roles disagree with the OAuth permission snapshot: fail closed.
    return { ok: false, response: finish(adminJson({ error: "not_guild_admin" }, 403)) };
  }

  return { ok: true, context: { config, session, guild, via, bot, finish } };
}
