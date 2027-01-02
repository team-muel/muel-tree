import { NextRequest } from "next/server";
import {
  adminJson,
  adminVia,
  applySessionCookie,
  botInviteUrl,
  fetchBotPresence,
  fetchUserGuilds,
  getAdminConfig,
  guildIconUrl,
  isGuildAdmin,
  missingAdminEnv,
  resolveSession,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Server selection list: only guilds where the signed-in user is owner,
// ADMINISTRATOR, or MANAGE_GUILD. Guilds the user merely belongs to are
// not returned, so the dashboard never renders other servers' names.
// `botPresent` is null when no bot token is configured or Discord could
// not be checked; it is never guessed. This list only annotates bot
// presence for selection — opening a guild goes through the route guard,
// which fails closed unless bot installation is verified.
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503);
  }
  const resolved = await resolveSession(req, config);
  const finish = (res: ReturnType<typeof adminJson>) =>
    applySessionCookie(res, req, resolved);
  if (resolved.storeUnavailable) {
    return finish(adminJson({ error: "auth_store_unavailable" }, 503));
  }
  if (!resolved.session) return finish(adminJson({ error: "login_required" }, 401));

  const guilds = await fetchUserGuilds(resolved.session.accessToken);
  if (!guilds) return finish(adminJson({ error: "discord_unavailable" }, 502));

  const administered = guilds.filter(isGuildAdmin);
  // Presence is checked per listed guild, not by listing every guild the
  // bot has joined (which truncates at scale and misreports absence).
  const botPresence = config.botToken
    ? await fetchBotPresence(config.botToken, administered.map((guild) => guild.id))
    : null;

  return finish(
    adminJson({
      guilds: administered
        .map((guild) => ({
          id: guild.id,
          name: guild.name,
          iconUrl: guildIconUrl(guild),
          via: adminVia(guild),
          botPresent: botPresence ? (botPresence.get(guild.id) ?? null) : null,
          inviteUrl: botInviteUrl(config, guild.id),
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "ko")),
    }),
  );
}
