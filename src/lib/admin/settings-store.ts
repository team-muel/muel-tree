// Server-only persistence for admin dashboard settings.
//
// Rows live in `muel_admin_settings` (see supabase/migrations/005_admin_settings.sql;
// the canonical migration belongs in muel-bot per supabase/migrations/README.md).
// Access is service-role only behind the admin route guard — RLS is enabled
// with no anon/authenticated policies, so the browser can never read or
// write this table directly.

import type { SettingScope, SettingValue, StoredSetting } from "@/config/admin-modules";
import { getServerSupabase } from "@/lib/server-supabase";

export class SettingsStoreUnavailable extends Error {
  constructor() {
    super("admin settings store unavailable");
    this.name = "SettingsStoreUnavailable";
  }
}

type Row = {
  scope_type: SettingScope;
  scope_id: string;
  module_key: string;
  setting_key: string;
  value: SettingValue;
  updated_by: string;
  updated_at: string;
};

function toStoredSetting(row: Row): StoredSetting {
  return {
    scopeType: row.scope_type,
    scopeId: row.scope_id,
    moduleKey: row.module_key,
    settingKey: row.setting_key,
    value: row.value,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  };
}

function mapError(error: { code?: string } | null): never {
  // 42P01 undefined_table / PGRST205 table not in schema cache: the
  // migration has not been applied yet. Surface that as a setup state,
  // not as a generic failure, and never echo database detail to clients.
  if (error?.code === "42P01" || error?.code === "PGRST205") {
    throw new SettingsStoreUnavailable();
  }
  throw new Error("admin settings query failed");
}

const COLUMNS = "scope_type, scope_id, module_key, setting_key, value, updated_by, updated_at";

/**
 * All rows relevant to one admin viewing one guild: guild layer, the
 * admin's own user layer, and every channel layer row in the guild
 * (channel-type designations and per-channel overrides). Other users'
 * personal rows are never selected.
 */
export async function listSettings(guildId: string, userId: string): Promise<StoredSetting[]> {
  let db;
  try {
    db = getServerSupabase();
  } catch {
    throw new SettingsStoreUnavailable();
  }
  const { data, error } = await db
    .from("muel_admin_settings")
    .select(COLUMNS)
    .eq("guild_id", guildId)
    .or(`scope_type.eq.guild,scope_type.eq.channel,and(scope_type.eq.user,scope_id.eq.${userId})`);
  if (error) mapError(error);
  return (data as Row[] | null ?? []).map(toStoredSetting);
}

export async function upsertSetting(input: {
  guildId: string;
  scopeType: SettingScope;
  scopeId: string;
  moduleKey: string;
  settingKey: string;
  value: SettingValue;
  updatedBy: string;
}): Promise<StoredSetting> {
  let db;
  try {
    db = getServerSupabase();
  } catch {
    throw new SettingsStoreUnavailable();
  }
  const { data, error } = await db
    .from("muel_admin_settings")
    .upsert(
      {
        guild_id: input.guildId,
        scope_type: input.scopeType,
        scope_id: input.scopeId,
        module_key: input.moduleKey,
        setting_key: input.settingKey,
        value: input.value,
        updated_by: input.updatedBy,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "guild_id,scope_type,scope_id,module_key,setting_key" },
    )
    .select(COLUMNS)
    .single();
  if (error) mapError(error);
  return toStoredSetting(data as Row);
}

/** Reset one setting to its default by removing the stored row. Idempotent. */
export async function deleteSetting(input: {
  guildId: string;
  scopeType: SettingScope;
  scopeId: string;
  moduleKey: string;
  settingKey: string;
}): Promise<void> {
  let db;
  try {
    db = getServerSupabase();
  } catch {
    throw new SettingsStoreUnavailable();
  }
  const { error } = await db
    .from("muel_admin_settings")
    .delete()
    .eq("guild_id", input.guildId)
    .eq("scope_type", input.scopeType)
    .eq("scope_id", input.scopeId)
    .eq("module_key", input.moduleKey)
    .eq("setting_key", input.settingKey);
  if (error) mapError(error);
}
