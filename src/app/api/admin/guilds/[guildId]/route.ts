import { NextRequest } from "next/server";
import { requireAdminGuild } from "@/lib/admin/guard";
import { adminJson, guildIconUrl } from "@/lib/admin/session";
import { SettingsStoreUnavailable, listSettings } from "@/lib/admin/settings-store";

export const dynamic = "force-dynamic";

// One manageable guild: admin basis, bot verification state, channel list
// (bot token only), and stored settings across the guild/channel/user
// layers. The guard has already verified bot installation and live admin
// roles — an unverified guild never reaches this handler. Settings-store
// absence is reported as a setup state so the UI can still show the
// login → server-selection flow before the migration is applied.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ guildId: string }> },
) {
  const { guildId } = await params;
  const guard = await requireAdminGuild(req, guildId);
  if (!guard.ok) return guard.response;
  const { session, guild, via, bot, finish } = guard.context;

  let settings: Awaited<ReturnType<typeof listSettings>> = [];
  let settingsStore: "ready" | "unavailable" = "ready";
  try {
    settings = await listSettings(guild.id, session.actorId);
  } catch (error) {
    if (error instanceof SettingsStoreUnavailable) {
      settingsStore = "unavailable";
    } else {
      return finish(adminJson({ error: "settings_unavailable" }, 503));
    }
  }

  return finish(
    adminJson({
      guild: { id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild), via },
      bot: {
        status: bot.status,
        memberRoleIds: bot.memberRoleIds,
        channelsKnown: bot.channelsKnown,
      },
      channels: bot.channels,
      settingsStore,
      settings,
    }),
  );
}
