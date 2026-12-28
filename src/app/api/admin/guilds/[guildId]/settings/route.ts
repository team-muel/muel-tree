import { NextRequest } from "next/server";
import { z } from "zod";
import {
  getSettingDefinition,
  isValidSettingValue,
} from "@/config/admin-modules";
import { requireAdminGuild } from "@/lib/admin/guard";
import { adminJson, fetchGuildChannels, isSameOrigin, isSnowflake } from "@/lib/admin/session";
import {
  SettingsStoreUnavailable,
  deleteSetting,
  upsertSetting,
} from "@/lib/admin/settings-store";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  scopeType: z.enum(["guild", "channel", "user"]),
  // Required for channel scope only. Guild/user scope ids are derived
  // server-side and a client-supplied mismatch is rejected, so an admin
  // can only ever write their own personal layer.
  scopeId: z.string().optional(),
  moduleKey: z.string().min(1).max(64),
  settingKey: z.string().min(1).max(64),
  // null resets the setting to its registry default (row removed).
  value: z.union([z.boolean(), z.string().max(64), z.null()]),
});

// Save one module setting at one layer. Validation order: same-origin →
// session → live admin gate → registry (module/setting/scope/value) →
// channel membership → store.
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ guildId: string }> },
) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const { guildId } = await params;
  const guard = await requireAdminGuild(req, guildId);
  if (!guard.ok) return guard.response;
  const { config, session, guild } = guard.context;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return adminJson({ error: "invalid_setting" }, 400);
  const { scopeType, moduleKey, settingKey, value } = parsed.data;

  const definition = getSettingDefinition(moduleKey, settingKey);
  if (!definition || !definition.scopes.includes(scopeType)) {
    return adminJson({ error: "invalid_setting" }, 400);
  }
  if (value !== null && !isValidSettingValue(definition, value)) {
    return adminJson({ error: "invalid_setting" }, 400);
  }

  let scopeId: string;
  if (scopeType === "guild") {
    if (parsed.data.scopeId && parsed.data.scopeId !== guild.id) {
      return adminJson({ error: "invalid_setting" }, 400);
    }
    scopeId = guild.id;
  } else if (scopeType === "user") {
    if (parsed.data.scopeId && parsed.data.scopeId !== session.user.id) {
      return adminJson({ error: "invalid_setting" }, 400);
    }
    scopeId = session.user.id;
  } else {
    if (!isSnowflake(parsed.data.scopeId)) {
      return adminJson({ error: "invalid_setting" }, 400);
    }
    scopeId = parsed.data.scopeId;
    // Resetting only removes a row in this guild, so a deleted channel's
    // leftover override can still be cleared.
    if (value !== null) {
      const channels = await fetchGuildChannels(config, guild.id);
      if (!channels) return adminJson({ error: "discord_unavailable" }, 502);
      if (!channels.some((channel) => channel.id === scopeId)) {
        return adminJson({ error: "channel_not_in_guild" }, 400);
      }
    }
  }

  try {
    if (value === null) {
      await deleteSetting({ guildId: guild.id, scopeType, scopeId, moduleKey, settingKey });
      return adminJson({ ok: true, reset: true });
    }
    const saved = await upsertSetting({
      guildId: guild.id,
      scopeType,
      scopeId,
      moduleKey,
      settingKey,
      value,
      updatedBy: session.user.id,
    });
    return adminJson({ ok: true, setting: saved });
  } catch (error) {
    if (error instanceof SettingsStoreUnavailable) {
      return adminJson({ error: "settings_store_unavailable" }, 503);
    }
    return adminJson({ error: "settings_unavailable" }, 503);
  }
}
