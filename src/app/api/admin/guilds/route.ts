import { NextRequest } from "next/server";
import {
  BotGuildCheck,
  adminJson,
  botGuildCheck,
  getAdminConfig,
  guildIconUrl,
  missingAdminEnv,
  readSession,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

// Server selection list: guilds the user administered at login, re-checked
// live with the bot token. Guilds without the bot, or where the user is no
// longer an admin, are left out. `unchecked` counts guilds Discord did not
// answer for, so a partial outage is not shown as "no servers".
export async function GET(req: NextRequest) {
  const config = getAdminConfig();
  if (!config) {
    return adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503);
  }
  const session = readSession(req, config);
  if (!session) return adminJson({ error: "login_required" }, 401);

  const queue = [...session.guildIds];
  const checks: BotGuildCheck[] = [];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        checks.push(await botGuildCheck(config, id, session.user.id));
      }
    }),
  );

  return adminJson({
    guilds: checks
      .flatMap((check) =>
        check.status === "admin"
          ? [{ id: check.guild.id, name: check.guild.name, iconUrl: guildIconUrl(check.guild), via: check.via }]
          : [],
      )
      .sort((a, b) => a.name.localeCompare(b.name, "ko")),
    unchecked: checks.filter((check) => check.status === "unavailable").length,
  });
}
