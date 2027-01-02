import { NextRequest } from "next/server";
import { BotSettingsChange, BotSettingsView, PostableChannel, botSettingsChange } from "@/config/bot-settings";
import { AdminContext, requireAdminGuild } from "@/lib/admin/guard";
import {
  AnnouncementLimitReached,
  AnnouncementEditingDisabled,
  announcementEditingEnabled,
  BotSettingsConflict,
  applyChange,
  readAnnouncement,
  readFeatures,
  readQotd,
  readWelcome,
} from "@/lib/admin/bot-settings-store";
import {
  BotChannelPermissions,
  adminJson,
  fetchBotChannelPermissions,
  guildIconUrl,
  isSameOrigin,
} from "@/lib/admin/session";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ guildId: string }> };
const MAX_BODY_BYTES = 16_384;

/** Text and announcement channels only, like the bot's own commands. */
const isPostable = (channel: { type: number }) => channel.type === 0 || channel.type === 5;

function missingIn(permissions: BotChannelPermissions | null, channelId: string): PostableChannel["missing"] {
  const has = permissions?.get(channelId);
  if (!has) return null;
  const welcome = [
    ...(has.has("view") ? [] : ["채널 보기"]),
    ...(has.has("send") ? [] : ["메시지 보내기"]),
  ];
  return {
    welcome,
    post: [...welcome, ...(has.has("embed") ? [] : ["링크 첨부"])],
    warnings: [
      ...(has.has("history") ? [] : ["메시지 기록 보기"]),
      ...(has.has("threads") ? [] : ["공개 스레드 만들기"]),
    ],
  };
}

// Nothing about the server is read from the database until the guard has
// confirmed, live, that Muel is there and this person administers it.
export async function GET(req: NextRequest, { params }: Params) {
  const guard = await requireAdminGuild(req, (await params).guildId);
  if (!guard.ok) return guard.response;
  const { config, guild, bot, finish } = guard.context;
  if (!bot.channelsKnown) return finish(adminJson({ error: "channel_list_unavailable" }, 502));
  try {
    const [permissions, features] = await Promise.all([
      fetchBotChannelPermissions(config, guild.id, bot),
      readFeatures(guild.id),
    ]);
    const view: BotSettingsView = {
      guild: { id: guild.id, name: guild.name, iconUrl: guildIconUrl(guild) },
      channels: bot.channels.filter(isPostable).map(({ id, name }) => ({ id, name, missing: missingIn(permissions, id) })),
      // @everyone (its id is the guild id) can never be pinged by Muel.
      roles: bot.roles.filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position).map(({ id, name }) => ({ id, name })),
      features,
    };
    return finish(adminJson(view));
  } catch (error) {
    console.error("[admin] bot settings read failed", error instanceof Error ? error.message : "unknown");
    return finish(adminJson({ error: "settings_unavailable" }, 503));
  }
}

/** Null when the change may be saved, otherwise the refusal. */
async function refusal(context: AdminContext, change: BotSettingsChange) {
  const { config, guild, bot } = context;
  let channelId: string | null = null;
  let feature: "welcome" | "post" = "post";
  if (change.kind === "welcome" || change.kind === "qotd") {
    feature = change.kind === "welcome" ? "welcome" : "post";
    const stored = await (change.kind === "welcome" ? readWelcome : readQotd)(guild.id);
    // Turning off must work even when the saved channel is gone or locked.
    if (change.enabled || stored?.channelId !== change.channelId) channelId = change.channelId;
  } else if (change.kind === "announcement.enabled") {
    if (change.enabled) channelId = (await readAnnouncement(guild.id, change.id))?.channelId ?? null;
  } else if (change.kind !== "announcement.delete") {
    channelId = change.channelId;
    if (change.mentionRoleId !== null) {
      if (change.mentionRoleId === guild.id || !bot.roles.some((role) => role.id === change.mentionRoleId)) {
        return adminJson({ error: "role_not_in_guild" }, 400);
      }
    }
  }
  if (channelId === null) return null;
  if (!bot.channelsKnown) return adminJson({ error: "channel_list_unavailable" }, 502);
  if (!bot.channels.some((channel) => channel.id === channelId && isPostable(channel))) {
    return adminJson({ error: "channel_not_in_guild" }, 400);
  }
  const missing = missingIn(await fetchBotChannelPermissions(config, guild.id, bot), channelId);
  if (!missing) return adminJson({ error: "bot_permissions_unknown" }, 502);
  return missing[feature].length > 0
    ? adminJson({ error: "bot_missing_permissions", missing: missing[feature] }, 409)
    : null;
}

export async function PUT(req: NextRequest, { params }: Params) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const guard = await requireAdminGuild(req, (await params).guildId);
  if (!guard.ok) return guard.response;
  const { session, guild, finish } = guard.context;

  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return finish(adminJson({ error: "invalid_change" }, 413));
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return finish(adminJson({ error: "invalid_change" }, 400));
  }
  const parsed = botSettingsChange.safeParse(body);
  if (!parsed.success) return finish(adminJson({ error: "invalid_change" }, 400));

  if (parsed.data.kind.startsWith("announcement.") && !announcementEditingEnabled()) {
    return finish(adminJson({ error: "announcement_preparing" }, 409));
  }

  try {
    const refused = await refusal(guard.context, parsed.data);
    if (refused) return finish(refused);
    await applyChange(guild.id, session.actorId, parsed.data);
  } catch (error) {
    if (error instanceof AnnouncementEditingDisabled) return finish(adminJson({ error: "announcement_preparing" }, 409));
    if (error instanceof BotSettingsConflict) return finish(adminJson({ error: "conflict" }, 409));
    if (error instanceof AnnouncementLimitReached) return finish(adminJson({ error: "announcement_limit" }, 409));
    console.error("[admin] bot settings save failed", error instanceof Error ? error.message : "unknown");
    return finish(adminJson({ error: "save_failed" }, 503));
  }
  // Saved. If only the re-read fails, say so instead of reporting a failed save.
  const features = await readFeatures(guild.id).catch(() => null);
  return finish(adminJson({ ok: true, features }));
}
