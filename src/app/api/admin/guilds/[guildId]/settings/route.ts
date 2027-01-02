import { NextRequest } from "next/server";
import { z } from "zod";
import {
  getSettingDefinition,
  isValidSettingValue,
} from "@/config/admin-modules";
import { requireAdminGuild } from "@/lib/admin/guard";
import { adminJson, isSameOrigin, isSnowflake } from "@/lib/admin/session";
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
// server session → live admin gate with verified bot installation →
// registry (module/setting/scope/value) → channel membership against the
// guild's live channel list → store. Channel membership that cannot be
// verified (channel list unavailable) or does not hold (channel belongs
// to another guild) fails closed before any upsert/delete — channel rows
// are never saved as unverified.
export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ guildId: string }> },
) {
  if (!isSameOrigin(req)) return adminJson({ error: "forbidden_origin" }, 403);
  const { guildId } = await params;
  const guard = await requireAdminGuild(req, guildId);
  if (!guard.ok) return guard.response;
  const { session, guild, bot, finish } = guard.context;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return finish(adminJson({ error: "invalid_setting" }, 400));
  const { scopeType, moduleKey, settingKey, value } = parsed.data;

  const definition = getSettingDefinition(moduleKey, settingKey);
  if (!definition || !definition.scopes.includes(scopeType)) {
    return finish(adminJson({ error: "invalid_setting" }, 400));
  }
  if (value !== null && !isValidSettingValue(definition, value)) {
    return finish(adminJson({ error: "invalid_setting" }, 400));
  }

  let scopeId: string;
  if (scopeType === "guild") {
    if (parsed.data.scopeId && parsed.data.scopeId !== guild.id) {
      return finish(adminJson({ error: "invalid_setting" }, 400));
    }
    scopeId = guild.id;
  } else if (scopeType === "user") {
    if (parsed.data.scopeId && parsed.data.scopeId !== session.actorId) {
      return finish(adminJson({ error: "invalid_setting" }, 400));
    }
    scopeId = session.actorId;
  } else {
    if (!isSnowflake(parsed.data.scopeId)) {
      return finish(adminJson({ error: "invalid_setting" }, 400));
    }
    scopeId = parsed.data.scopeId;
    if (!bot.channelsKnown) {
      // Membership is unknown, not empty: refuse the write (including
      // resets) instead of storing a row for a channel that may belong
      // to another guild.
      return finish(adminJson({ error: "channel_list_unavailable" }, 502));
    }
    if (!bot.channels.some((channel) => channel.id === scopeId)) {
      return finish(adminJson({ error: "channel_not_in_guild" }, 400));
    }
  }

  try {
    if (value === null) {
      await deleteSetting({ guildId: guild.id, scopeType, scopeId, moduleKey, settingKey });
      return finish(adminJson({ ok: true, reset: true, warnings: [] }));
    }
    const saved = await upsertSetting({
      guildId: guild.id,
      scopeType,
      scopeId,
      moduleKey,
      settingKey,
      value,
      updatedBy: session.actorId,
    });
    return finish(adminJson({ ok: true, setting: saved, warnings: [] }));
  } catch (error) {
    if (error instanceof SettingsStoreUnavailable) {
      return finish(adminJson({ error: "settings_store_unavailable" }, 503));
    }
    return finish(adminJson({ error: "settings_unavailable" }, 503));
  }
}
