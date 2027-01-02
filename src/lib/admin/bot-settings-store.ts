// Server-only reads and writes of the tables muel-bot reads for /환영,
// /오늘의질문 and /반복공지. Call only behind requireAdminGuild; every query is
// scoped to that guild, so an id from another server finds nothing.
//
// The same rows can be changed by commands in Discord, so every write names the
// version it was based on and refuses (BotSettingsConflict) if that moved on.

import {
  Announcement,
  BotFeatures,
  BotSettingsChange,
  MAX_ANNOUNCEMENTS,
  QotdSettings,
  WelcomeSettings,
} from "@/config/bot-settings";
import { DEFAULT_TIME_ZONE, WeeklyRule, occurrenceToSkip } from "@/lib/muel-schedule";
import { getServerSupabase } from "@/lib/server-supabase";

export class BotSettingsConflict extends Error {}
export class AnnouncementLimitReached extends Error {}
export class AnnouncementEditingDisabled extends Error {}

/** Server-only opt-in after the atomic scheduler/DB contract is deployed. */
export function announcementEditingEnabled(): boolean {
  return process.env.MUEL_ADMIN_RECURRING_NOTICES_ENABLED === "true";
}

const WELCOME = "muel_welcome_configs";
const QOTD = "muel_qotd_configs";
const QUESTIONS = "muel_qotd_questions";
const ANNOUNCEMENTS = "muel_announcements";
const RUNS = "muel_scheduled_runs";
const ANNOUNCEMENT_COLUMNS =
  "id,channel_id,title,body,days_mask,post_hour,post_minute,timezone,mention_role_id,enabled,updated_at";
const MAX_RUN_ATTEMPTS = 3;
const SKIPPED = "skipped: the schedule was changed after this time had passed";

type DbError = { code?: string } | null;
/** Database detail stays on the server. */
function check(error: DbError, step: string) {
  if (error) throw new Error(`bot settings: ${step} failed (${error.code ?? "unknown"})`);
}

type AnnouncementRow = {
  id: number; channel_id: string; title: string | null; body: string; days_mask: number;
  post_hour: number; post_minute: number; timezone: string; mention_role_id: string | null;
  enabled: boolean; updated_at: string;
};
const toAnnouncement = (row: AnnouncementRow): Announcement => ({
  id: row.id,
  channelId: row.channel_id,
  title: row.title,
  body: row.body,
  daysMask: row.days_mask,
  hour: row.post_hour,
  minute: row.post_minute,
  timeZone: row.timezone || DEFAULT_TIME_ZONE,
  mentionRoleId: row.mention_role_id,
  enabled: row.enabled,
  updatedAt: row.updated_at,
});

export async function readWelcome(guildId: string): Promise<WelcomeSettings | null> {
  const { data, error } = await getServerSupabase().from(WELCOME)
    .select("channel_id,enabled,updated_at").eq("guild_id", guildId).maybeSingle();
  check(error, "read welcome");
  return data && { channelId: data.channel_id, enabled: data.enabled, updatedAt: data.updated_at };
}

export async function readQotd(guildId: string): Promise<QotdSettings | null> {
  const { data, error } = await getServerSupabase().from(QOTD)
    .select("channel_id,post_hour,post_minute,timezone,open_thread,enabled,updated_at")
    .eq("guild_id", guildId).maybeSingle();
  check(error, "read qotd");
  return data && {
    channelId: data.channel_id,
    hour: data.post_hour,
    minute: data.post_minute,
    timeZone: data.timezone || DEFAULT_TIME_ZONE,
    openThread: data.open_thread,
    enabled: data.enabled,
    updatedAt: data.updated_at,
  };
}

export async function readAnnouncement(guildId: string, id: number): Promise<Announcement | null> {
  const { data, error } = await getServerSupabase().from(ANNOUNCEMENTS)
    .select(ANNOUNCEMENT_COLUMNS).eq("guild_id", guildId).eq("id", id).maybeSingle();
  check(error, "read announcement");
  return data && toAnnouncement(data as AnnouncementRow);
}

export async function readFeatures(guildId: string): Promise<BotFeatures> {
  const db = getServerSupabase();
  const count = async (status: "approved" | "pending") => {
    let query = db.from(QUESTIONS).select("id", { count: "exact", head: true })
      .eq("guild_id", guildId).eq("status", status);
    if (status === "approved") query = query.is("used_at", null);
    const { count: total, error } = await query;
    check(error, "count questions");
    return total ?? 0;
  };
  const list = async () => {
    const { data, error } = await db.from(ANNOUNCEMENTS).select(ANNOUNCEMENT_COLUMNS)
      .eq("guild_id", guildId).order("id", { ascending: true }).limit(MAX_ANNOUNCEMENTS * 2);
    check(error, "list announcements");
    return ((data ?? []) as AnnouncementRow[]).map(toAnnouncement);
  };
  const announcementsEditable = announcementEditingEnabled();
  const [welcome, qotd, ready, pending, announcements] = await Promise.all([
    readWelcome(guildId), readQotd(guildId), count("approved"), count("pending"), announcementsEditable ? list() : Promise.resolve([]),
  ]);
  return { welcome, qotd, questions: { ready, pending }, announcements, announcementsEditable };
}

/** One row per guild: insert only if there was none, update only if unchanged. */
async function saveConfig(
  table: typeof WELCOME | typeof QOTD,
  guildId: string,
  expectedUpdatedAt: string | null,
  values: Record<string, unknown>,
) {
  const db = getServerSupabase();
  const row = { ...values, updated_at: new Date().toISOString() };
  if (expectedUpdatedAt === null) {
    const { error } = await db.from(table).insert({ guild_id: guildId, ...row });
    if (error?.code === "23505") throw new BotSettingsConflict();
    check(error, "insert config");
    return;
  }
  const { data, error } = await db.from(table).update(row)
    .eq("guild_id", guildId).eq("updated_at", expectedUpdatedAt).select("guild_id");
  check(error, "update config");
  if (!data?.length) throw new BotSettingsConflict();
}

const ruleOf = (row: Pick<Announcement, "daysMask" | "hour" | "minute" | "enabled">, timeZone: string): WeeklyRule & { enabled: boolean } =>
  ({ daysMask: row.daysMask, hour: row.hour, minute: row.minute, enabled: row.enabled, timeZone });

/** Same as the bot: a change must not itself trigger a late post for today. */
async function skipOccurrence(guildId: string, row: Announcement, occurrenceKey: string) {
  const db = getServerSupabase();
  const { error } = await db.from(RUNS).insert({
    kind: "announcement",
    ref_id: String(row.id),
    occurrence_key: occurrenceKey,
    guild_id: guildId,
    channel_id: row.channelId,
    status: "failed",
    attempts: 1,
    last_error: SKIPPED,
  });
  if (error?.code !== "23505") return check(error, "skip occurrence");
  const { error: closeError } = await db.from(RUNS)
    .update({ attempts: MAX_RUN_ATTEMPTS, last_error: SKIPPED })
    .eq("kind", "announcement").eq("ref_id", String(row.id))
    .like("occurrence_key", `${occurrenceKey}%`).in("status", ["pending", "released"]);
  check(closeError, "close claimed occurrence");
}

async function updateAnnouncement(
  guildId: string,
  before: Announcement,
  after: Announcement,
  expectedUpdatedAt: string,
  values: Record<string, unknown>,
) {
  const skip = occurrenceToSkip(ruleOf(before, before.timeZone), ruleOf(after, before.timeZone), Date.now());
  if (skip) await skipOccurrence(guildId, before, skip);
  const { data, error } = await getServerSupabase().from(ANNOUNCEMENTS)
    .update({ ...values, updated_at: new Date().toISOString() })
    .eq("guild_id", guildId).eq("id", before.id).eq("updated_at", expectedUpdatedAt).select("id");
  check(error, "update announcement");
  if (!data?.length) throw new BotSettingsConflict();
}

async function createAnnouncement(guildId: string, actorId: string, values: Record<string, unknown>) {
  const db = getServerSupabase();
  const countRows = async () => {
    const { count, error } = await db.from(ANNOUNCEMENTS)
      .select("id", { count: "exact", head: true }).eq("guild_id", guildId);
    check(error, "count announcements");
    return count ?? 0;
  };
  if (await countRows() >= MAX_ANNOUNCEMENTS) throw new AnnouncementLimitReached();
  const { data, error } = await db.from(ANNOUNCEMENTS)
    .insert({ ...values, guild_id: guildId, timezone: DEFAULT_TIME_ZONE, enabled: true, created_by_user_id: actorId })
    .select("id").single();
  check(error, "create announcement");
  // Two admins can pass the first count together, so count again and give way.
  if (await countRows() > MAX_ANNOUNCEMENTS) {
    const { error: undoError } = await db.from(ANNOUNCEMENTS).delete().eq("guild_id", guildId).eq("id", data!.id);
    check(undoError, "undo announcement");
    throw new AnnouncementLimitReached();
  }
}

/** Apply one validated change. The caller has checked the channel and role. */
export async function applyChange(guildId: string, actorId: string, change: BotSettingsChange): Promise<void> {
  if (change.kind.startsWith("announcement.") && !announcementEditingEnabled()) throw new AnnouncementEditingDisabled();
  if (change.kind === "welcome") {
    return saveConfig(WELCOME, guildId, change.expectedUpdatedAt, {
      channel_id: change.channelId, enabled: change.enabled, set_by_user_id: actorId,
    });
  }
  if (change.kind === "qotd") {
    return saveConfig(QOTD, guildId, change.expectedUpdatedAt, {
      channel_id: change.channelId, post_hour: change.hour, post_minute: change.minute,
      timezone: DEFAULT_TIME_ZONE, open_thread: change.openThread, enabled: change.enabled, set_by_user_id: actorId,
    });
  }
  if (change.kind === "announcement.delete") {
    const { data, error } = await getServerSupabase().from(ANNOUNCEMENTS).delete()
      .eq("guild_id", guildId).eq("id", change.id).eq("updated_at", change.expectedUpdatedAt).select("id");
    check(error, "delete announcement");
    if (!data?.length) throw new BotSettingsConflict();
    return;
  }

  const values = change.kind === "announcement.enabled"
    ? { enabled: change.enabled }
    : {
        channel_id: change.channelId, title: change.title || null, body: change.body, days_mask: change.daysMask,
        post_hour: change.hour, post_minute: change.minute, mention_role_id: change.mentionRoleId,
      };
  if (change.kind === "announcement.create") return createAnnouncement(guildId, actorId, values);

  const before = await readAnnouncement(guildId, change.id);
  if (!before || before.updatedAt !== change.expectedUpdatedAt) throw new BotSettingsConflict();
  const after = change.kind === "announcement.enabled"
    ? { ...before, enabled: change.enabled }
    : { ...before, daysMask: change.daysMask, hour: change.hour, minute: change.minute };
  return updateAnnouncement(guildId, before, after, change.expectedUpdatedAt, values);
}
