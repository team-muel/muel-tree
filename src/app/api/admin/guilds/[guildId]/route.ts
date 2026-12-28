import { NextRequest } from "next/server";
import { requireAdminGuild } from "@/lib/admin/guard";
import { adminJson, fetchGuildChannels, guildIconUrl } from "@/lib/admin/session";
import { SettingsStoreUnavailable, listSettings } from "@/lib/admin/settings-store";

export const dynamic = "force-dynamic";

// One manageable guild: admin basis, channel list, and stored settings across the guild/channel/user
// layers. Settings-store absence is reported as a setup state so the UI
// can still show the login → server-selection flow before the migration
// is applied.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ guildId: string }> },
) {
  const { guildId } = await params;
  const guard = await requireAdminGuild(req, guildId);
  if (!guard.ok) return guard.response;
  const { config, session, guild, via } = guard.context;

  let settings: Awaited<ReturnType<typeof listSettings>> = [];
  let settingsStore: "ready" | "unavailable" = "ready";
  try {
    settings = await listSettings(guild.id, session.user.id);
  } catch (error) {
    if (error instanceof SettingsStoreUnavailable) {
      settingsStore = "unavailable";
    } else {
      return adminJson({ error: "settings_unavailable" }, 503);
    }
  }

  const channels = await fetchGuildChannels(config, guild.id);
  return adminJson({
    guild: { id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild), via },
    channelsKnown: channels !== null,
    channels: channels ?? [],
    settingsStore,
    settings,
  });
}
