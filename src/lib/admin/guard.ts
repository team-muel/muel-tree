// Server-only guard shared by admin guild routes: server session → live
// guild list → contract authorization (admin permission + verified bot
// installation) → live role recomputation. Every step fails closed: a
// guild whose bot installation is not verified (not_configured /
// bot_absent / unavailable) is neither readable nor writable, however
// strong the OAuth permission snapshot looks.

import { NextRequest, NextResponse } from "next/server";
import { authorizeWebGuild } from "@/lib/muel-web-admin-contract";
import {
  AdminConfig,
  AdminSession,
  BotGuildCheck,
  PartialGuild,
  adminJson,
  adminVia,
  applySessionCookie,
  botGuildCheck,
  fetchUserGuilds,
  getAdminConfig,
  isSnowflake,
  missingAdminEnv,
  resolveSession,
} from "@/lib/admin/session";

export type AdminContext = {
  config: AdminConfig;
  session: AdminSession;
  guild: PartialGuild;
  via: "owner" | "administrator" | "manage_guild";
  /** Always "verified" here; anything else was rejected by the guard. */
  bot: Extract<BotGuildCheck, { status: "verified" }>;
  /** Apply any session-cookie clear to the final response. */
  finish: (res: NextResponse) => NextResponse;
};

export type GuardResult =
  | { ok: true; context: AdminContext }
  | { ok: false; response: NextResponse };

export async function requireAdminGuild(req: NextRequest, guildId: string): Promise<GuardResult> {
  const config = getAdminConfig();
  if (!config) {
    return {
      ok: false,
      response: adminJson({ error: "admin_not_configured", missing: missingAdminEnv() }, 503),
    };
  }
  if (!isSnowflake(guildId)) {
    return { ok: false, response: adminJson({ error: "invalid_guild" }, 400) };
  }

  const resolved = await resolveSession(req, config);
  const finish = (res: NextResponse) => applySessionCookie(res, req, resolved);
  if (resolved.storeUnavailable) {
    return { ok: false, response: finish(adminJson({ error: "auth_store_unavailable" }, 503)) };
  }
  if (!resolved.session) {
    return { ok: false, response: finish(adminJson({ error: "login_required" }, 401)) };
  }
  const session = resolved.session;

  // The guild list is fetched live on every request and checked through
  // the web contract, so a revoked role, a guild the user left, or a
  // duplicate/malformed guild entry stops passing immediately — the
  // session alone never grants admin rights. The bot check runs inside
  // the contract's botInstalled step and its result is kept for the
  // role/channel decisions below.
  const state: {
    guilds: PartialGuild[] | null;
    guildsUnavailable: boolean;
    bot: BotGuildCheck | null;
  } = { guilds: null, guildsUnavailable: false, bot: null };
  const authorized = await authorizeWebGuild(
    { actorId: session.actorId, accessToken: session.accessToken, expiresAt: session.expiresAt },
    guildId,
    {
      guilds: async (token) => {
        state.guilds = await fetchUserGuilds(token);
        if (!state.guilds) {
          state.guildsUnavailable = true;
          throw new Error("discord guild list unavailable");
        }
        return state.guilds;
      },
      botInstalled: async (target) => {
        state.bot = await botGuildCheck(config, target, session.actorId);
        return state.bot.status === "verified";
      },
    },
  );

  if (state.guildsUnavailable) {
    return { ok: false, response: finish(adminJson({ error: "discord_unavailable" }, 502)) };
  }
  const guild = state.guilds?.find((g) => g.id === guildId) ?? null;
  const via = guild ? adminVia(guild) : null;
  if (!guild || !via) {
    return { ok: false, response: finish(adminJson({ error: "not_guild_admin" }, 403)) };
  }
  const bot = state.bot;
  if (!bot || bot.status !== "verified") {
    // Bot installation unconfirmed: fail closed for reads and writes.
    // (bot is null only when the contract rejected the guild entry
    // itself — duplicate or malformed — before the bot step.)
    if (!bot) {
      return { ok: false, response: finish(adminJson({ error: "not_guild_admin" }, 403)) };
    }
    const failure =
      bot.status === "not_configured"
        ? { error: "bot_not_configured", status: 503 }
        : bot.status === "bot_absent"
          ? { error: "bot_absent", status: 403 }
          : { error: "bot_unavailable", status: 502 };
    return { ok: false, response: finish(adminJson({ error: failure.error }, failure.status)) };
  }
  if (!bot.computedAdmin) {
    // Live roles disagree with the OAuth permission snapshot (including
    // a bot-confirmed non-member): fail closed.
    return { ok: false, response: finish(adminJson({ error: "not_guild_admin" }, 403)) };
  }
  if (!authorized) {
    // Guild and bot verified but the contract still refused: the
    // session crossed its absolute expiry during the checks.
    return { ok: false, response: finish(adminJson({ error: "login_required" }, 401)) };
  }

  return { ok: true, context: { config, session, guild, via, bot, finish } };
}
