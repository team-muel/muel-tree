import { z } from "zod";

/** The deployment-independent wire contract for the Muel Bot service-only queue. */
export const memberLeftId = z.string().regex(/^\d{17,20}$/);
export const memberLeftDate = z.string().datetime({ offset: true });
export const DEFAULT_MEMBER_LEFT_TEMPLATE = "{user} 님이 {server} 서버를 떠났어요. 현재 멤버 {memberCount}명";
export const MEMBER_LEFT_TONE = "#e67e22";

export const memberLeftTemplate = z.string().max(1000).refine(
  value => !/[{}]/.test(value.replace(/\{(?:user|server|memberCount)\}/g, "")),
  "지원하지 않는 변수 또는 닫히지 않은 중괄호입니다.",
);

export const memberLeftSettings = z.object({
  channel_id: memberLeftId,
  enabled: z.boolean(),
  message_template: memberLeftTemplate,
  show_nickname: z.boolean(),
  show_joined_at: z.boolean(),
  show_created_at: z.boolean(),
  show_banner: z.boolean(),
  dyno_disabled_confirmed: z.boolean(),
  alrohang_disabled_confirmed: z.boolean(),
}).strict();

export const memberLeftSave = memberLeftSettings.extend({
  expected_updated_at: memberLeftDate.nullable(),
}).superRefine((value, ctx) => {
  if (value.enabled && (!value.dyno_disabled_confirmed || !value.alrohang_disabled_confirmed)) {
    ctx.addIssue({ code: "custom", path: ["enabled"], message: "두 기존 봇의 퇴장 로그를 끈 후 활성화하세요." });
  }
});

export const memberLeftTest = z.object({
  channel_id: memberLeftId, test_confirmed: z.literal(true),
}).strict();

export const memberLeftConfigRow = memberLeftSettings.extend({
  guild_id: memberLeftId,
  updated_at: memberLeftDate,
});

export const memberLeftRecent = z.object({
  kind: z.enum(["departure", "test"]),
  status: z.enum(["claimed", "sent", "failed", "uncertain"]),
  created_at: memberLeftDate,
  sent_at: memberLeftDate.nullable(),
}).strict();

export const memberLeftRead = z.object({
  guild_id: memberLeftId,
  scope: z.enum(["godak", "home"]),
  channels: z.array(z.object({ id: memberLeftId, name: z.string().min(1).max(100) }).strict()).max(100),
  config: memberLeftConfigRow.nullable(),
  recent: z.array(memberLeftRecent).max(20),
  test_allowed: z.boolean(),
}).strict().superRefine((value, ctx) => {
  if (value.config && value.config.guild_id !== value.guild_id) {
    ctx.addIssue({ code: "custom", path: ["config"], message: "wrong guild configuration" });
  }
  if (value.scope !== "home" && value.test_allowed) {
    ctx.addIssue({ code: "custom", path: ["test_allowed"], message: "testing is Home-only" });
  }
  if (value.scope === "godak" && value.channels.some(channel => channel.id !== "1335712050470453331")) {
    ctx.addIssue({ code: "custom", path: ["channels"], message: "Godak destination outside approved scope" });
  }
});

export const memberLeftAck = z.object({ ok: z.literal(true) }).strict();
export type MemberLeftSettings = z.infer<typeof memberLeftSettings>;
export type MemberLeftRead = z.infer<typeof memberLeftRead>;
export type MemberLeftSave = z.infer<typeof memberLeftSave>;
export type MemberLeftTest = z.infer<typeof memberLeftTest>;

export function defaultMemberLeftSettings(channel_id: string): MemberLeftSettings {
  return {
    channel_id, enabled: false, message_template: DEFAULT_MEMBER_LEFT_TEMPLATE,
    show_nickname: true, show_joined_at: true, show_created_at: true, show_banner: true,
    dyno_disabled_confirmed: false, alrohang_disabled_confirmed: false,
  };
}

/** Single-pass literal substitution. Never interpret or recursively expand sample text. */
export function renderMemberLeftTemplate(
  template: string,
  sample: { user: string; server: string; memberCount: string },
): string {
  return template.replace(/\{(user|server|memberCount)\}/g, (_, key: keyof typeof sample) => sample[key]);
}
