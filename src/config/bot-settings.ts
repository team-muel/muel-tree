// What the admin panel can show and change for one server: the settings
// muel-bot really reads (/환영, /오늘의질문, /반복공지). Client-safe: shapes,
// limits and validation only. Limits match the bot's commands and tables.

import { z } from "zod";

export const MAX_ANNOUNCEMENTS = 10;
export const ANNOUNCEMENT_TITLE_MAX = 100;
export const ANNOUNCEMENT_BODY_MAX = 1800;

const snowflake = z.string().regex(/^\d{17,20}$/);
/** The row version the form was opened with; null means "there was no row". */
const version = z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]{8,15}(?:Z|[+-]\d{2}:\d{2})$/);
const hour = z.number().int().min(0).max(23);
const minute = z.number().int().min(0).max(59);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const announcementValues = {
  channelId: snowflake,
  title: z.string().trim().max(ANNOUNCEMENT_TITLE_MAX),
  body: z.string().trim().min(1).max(ANNOUNCEMENT_BODY_MAX),
  daysMask: z.number().int().min(1).max(127),
  hour,
  minute,
  mentionRoleId: snowflake.nullable(),
};

export const botSettingsChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("welcome"), enabled: z.boolean(), channelId: snowflake, expectedUpdatedAt: version.nullable() }),
  z.strictObject({
    kind: z.literal("qotd"), enabled: z.boolean(), channelId: snowflake, hour, minute,
    openThread: z.boolean(), expectedUpdatedAt: version.nullable(),
  }),
  z.strictObject({ kind: z.literal("announcement.create"), ...announcementValues }),
  z.strictObject({ kind: z.literal("announcement.update"), id, expectedUpdatedAt: version, ...announcementValues }),
  z.strictObject({ kind: z.literal("announcement.enabled"), id, expectedUpdatedAt: version, enabled: z.boolean() }),
  z.strictObject({ kind: z.literal("announcement.delete"), id, expectedUpdatedAt: version }),
]);

export type BotSettingsChange = z.infer<typeof botSettingsChange>;

export type WelcomeSettings = { channelId: string; enabled: boolean; updatedAt: string };
export type QotdSettings = {
  channelId: string;
  hour: number;
  minute: number;
  timeZone: string;
  openThread: boolean;
  enabled: boolean;
  updatedAt: string;
};
export type Announcement = {
  id: number;
  channelId: string;
  title: string | null;
  body: string;
  daysMask: number;
  hour: number;
  minute: number;
  timeZone: string;
  mentionRoleId: string | null;
  enabled: boolean;
  updatedAt: string;
};
export type BotFeatures = {
  welcome: WelcomeSettings | null;
  qotd: QotdSettings | null;
  /** Counts only. Question text and who suggested it stay in Discord. */
  questions: { ready: number; pending: number };
  announcements: Announcement[];
  /** Server policy: false means preparing, not an empty or disabled schedule. */
  announcementsEditable: boolean;
};

export type PostableChannel = {
  id: string;
  name: string;
  /** Muel's missing permissions here, in Discord's own words; null = could not be checked. */
  missing: { welcome: string[]; post: string[]; warnings: string[] } | null;
};
export type BotSettingsView = {
  guild: { id: string; name: string; iconUrl: string | null };
  channels: PostableChannel[];
  roles: { id: string; name: string }[];
  features: BotFeatures;
};
