// Admin dashboard module/setting registry (client-safe: no secrets, no I/O).
//
// This is the single source of truth for what the web dashboard may store.
// The API validates every write against this registry, so a client can never
// invent a module, setting, scope, or value shape. Adding a module means
// adding an entry here first; the bot reads the same keys from
// `muel_admin_settings` and must re-validate channel/guild membership at use
// time (a stored channel id is configuration, not proof of membership).
//
// Settings resolve across three layers:
//   guild   — server-wide default chosen by a server admin
//   channel — per-channel override / channel-type designation
//   user    — personal preference of the signed-in admin (self only)
// Each setting declares its own precedence, because gating settings
// (e.g. "notifications off in this channel") must let the channel win,
// while preference settings (e.g. delivery target) must let the user win.

export type SettingScope = "guild" | "channel" | "user";

export type SettingValue = boolean | string;

export type SettingDefinition = {
  key: string;
  label: string;
  description: string;
  type: "boolean" | "enum";
  /** Allowed values when type is "enum". */
  options?: readonly { value: string; label: string }[];
  /** Layers this setting may be stored at. */
  scopes: readonly SettingScope[];
  /** Resolution order, first stored value wins. */
  precedence: readonly SettingScope[];
  defaultValue: SettingValue;
};

export type AdminModule = {
  key: string;
  label: string;
  description: string;
  settings: readonly SettingDefinition[];
};

// Channel-type designation: what a channel is *for*, independent of modules.
// Stored as module "channels", setting "type", scope "channel". A channel
// with no stored row is unassigned; there is no implicit type from its name.
export const CHANNEL_TYPES = [
  { value: "commands", label: "명령" },
  { value: "logs", label: "로그" },
  { value: "announcements", label: "공지" },
  { value: "notifications", label: "알림" },
  { value: "tts", label: "TTS" },
  { value: "support", label: "문의·지원" },
  { value: "diary", label: "일기장" },
] as const;

export type ChannelType = (typeof CHANNEL_TYPES)[number]["value"];

export const CHANNEL_TYPE_MODULE = "channels";
export const CHANNEL_TYPE_SETTING: SettingDefinition = {
  key: "type",
  label: "채널 타입",
  description: "이 채널의 용도를 지정합니다. 모듈은 타입으로 채널을 찾습니다.",
  type: "enum",
  options: CHANNEL_TYPES,
  scopes: ["channel"],
  precedence: ["channel"],
  defaultValue: "",
};

// Skeleton module set. These keys are configuration only: storing a value
// here does not by itself enable any bot behavior, and nothing in this
// registry touches community content, memory, or the privacy hold.
export const adminModules: readonly AdminModule[] = [
  {
    key: "member-logs",
    label: "멤버 로그",
    description: "멤버 퇴장 등 서버 로그를 로그 타입 채널에 남깁니다.",
    settings: [
      {
        key: "enabled",
        label: "멤버 로그 사용",
        description: "서버 기본값이며, 채널마다 끌 수 있습니다.",
        type: "boolean",
        scopes: ["guild", "channel"],
        precedence: ["channel", "guild"],
        defaultValue: false,
      },
    ],
  },
  {
    key: "notifications",
    label: "알림",
    description: "구독한 채널의 새 글·영상 알림을 보냅니다.",
    settings: [
      {
        key: "enabled",
        label: "알림 사용",
        description: "채널에서 끄면 개인 설정보다 우선합니다.",
        type: "boolean",
        scopes: ["guild", "channel", "user"],
        precedence: ["channel", "user", "guild"],
        defaultValue: false,
      },
      {
        key: "delivery",
        label: "알림 받는 곳",
        description: "개인 선호입니다. 채널·서버 기본값보다 우선합니다.",
        type: "enum",
        options: [
          { value: "channel", label: "채널" },
          { value: "dm", label: "DM" },
        ],
        scopes: ["guild", "user"],
        precedence: ["user", "guild"],
        defaultValue: "channel",
      },
    ],
  },
  {
    key: "commands",
    label: "명령",
    description: "슬래시 명령 응답을 허용할 범위를 정합니다.",
    settings: [
      {
        key: "enabled",
        label: "명령 응답 사용",
        description: "명령 타입 채널에서만 켜는 식으로 채널마다 정할 수 있습니다.",
        type: "boolean",
        scopes: ["guild", "channel"],
        precedence: ["channel", "guild"],
        defaultValue: true,
      },
    ],
  },
];

export function getAdminModule(moduleKey: string): AdminModule | undefined {
  if (moduleKey === CHANNEL_TYPE_MODULE) {
    return {
      key: CHANNEL_TYPE_MODULE,
      label: "채널 타입",
      description: CHANNEL_TYPE_SETTING.description,
      settings: [CHANNEL_TYPE_SETTING],
    };
  }
  return adminModules.find((m) => m.key === moduleKey);
}

export function getSettingDefinition(
  moduleKey: string,
  settingKey: string,
): SettingDefinition | undefined {
  return getAdminModule(moduleKey)?.settings.find((s) => s.key === settingKey);
}

export function isValidSettingValue(
  definition: SettingDefinition,
  value: unknown,
): value is SettingValue {
  if (definition.type === "boolean") return typeof value === "boolean";
  return (
    typeof value === "string" &&
    (definition.options ?? []).some((option) => option.value === value)
  );
}

export type StoredSetting = {
  scopeType: SettingScope;
  scopeId: string;
  moduleKey: string;
  settingKey: string;
  value: SettingValue;
  updatedBy: string;
  updatedAt: string;
};

export type ResolvedSetting = {
  value: SettingValue;
  /** Layer the value came from, or "default" when nothing is stored. */
  source: SettingScope | "default";
};

/**
 * Resolve one setting from the rows stored for a (guild, channel, user)
 * context. `rows` may contain other settings; only matching rows in scopes
 * named by the definition's precedence are considered.
 */
export function resolveSetting(
  definition: SettingDefinition,
  moduleKey: string,
  rows: readonly StoredSetting[],
  context: { guildId: string; channelId?: string; userId: string },
): ResolvedSetting {
  const scopeIdFor = (scope: SettingScope): string | undefined =>
    scope === "guild"
      ? context.guildId
      : scope === "channel"
        ? context.channelId
        : context.userId;

  for (const scope of definition.precedence) {
    const scopeId = scopeIdFor(scope);
    if (!scopeId) continue;
    const row = rows.find(
      (r) =>
        r.moduleKey === moduleKey &&
        r.settingKey === definition.key &&
        r.scopeType === scope &&
        r.scopeId === scopeId &&
        isValidSettingValue(definition, r.value),
    );
    if (row) return { value: row.value, source: scope };
  }
  return { value: definition.defaultValue, source: "default" };
}
