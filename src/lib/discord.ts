import { DiscordSDK, patchUrlMappings, Events } from "@discord/embedded-app-sdk";
import { getActivity } from "@/config/activities";
import { appFetch } from "@/lib/app-fetch";
import { createDiscordPkce } from "./discord-pkce";
import { isInsideDiscord as launchIsInsideDiscord, restoreLaunchParamsToUrl } from "./discord-launch";

export type DiscordUser = {
  id: string;
  username: string;
  avatar: string | null;
};

export type DiscordSession = {
  sdk: DiscordSDK;
  user: DiscordUser | null;
  accessToken: string | null;
  authError: string | null;
  context: {
    guildId: string | null;
    channelId: string | null;
    instanceId: string | null;
  };
};

const sessions = new Map<string, DiscordSession>();

export type InstanceParticipant = {
  id: string;
  username: string;
  global_name?: string | null;
  nickname?: string;
  /** Discord 아바타 해시 (CDN URL 아님). 프리뷰 목 데이터는 data:/http URL 을 직접 넣는다. */
  avatar?: string | null;
};

/**
 * Activity 참가자의 아바타 이미지 URL.
 * Discord CDN 은 Activity CSP 허용 대상 — 매치 토큰(avatar_url)과 같은 경로.
 */
export function participantAvatarUrl(p: InstanceParticipant, size = 128): string | null {
  if (!p.avatar) return null;
  if (p.avatar.startsWith("data:") || p.avatar.startsWith("http")) return p.avatar;
  return `https://cdn.discordapp.com/avatars/${p.id}/${p.avatar}.png?size=${size}`;
}

type SdkParticipants = {
  commands: { getInstanceConnectedParticipants: () => Promise<unknown> };
  subscribe: (event: string, handler: (data: unknown) => void) => void;
  unsubscribe: (event: string, handler: (data: unknown) => void) => void;
};

function participantsFrom(res: unknown): InstanceParticipant[] {
  const list = (res as { participants?: unknown } | null)?.participants;
  return Array.isArray(list) ? (list as InstanceParticipant[]) : [];
}

// Discord Activity instance roster (everyone who launched the Activity in this
// voice channel), independent of who has joined the match yet.
export async function getInstanceParticipants(activitySlug: string): Promise<InstanceParticipant[]> {
  const s = sessions.get(activitySlug);
  if (!s) return [];
  const sdk = s.sdk as unknown as SdkParticipants;
  try {
    return participantsFrom(await sdk.commands.getInstanceConnectedParticipants());
  } catch {
    return [];
  }
}

export function subscribeInstanceParticipants(
  activitySlug: string,
  cb: (participants: InstanceParticipant[]) => void,
): () => void {
  const s = sessions.get(activitySlug);
  if (!s) return () => {};
  const sdk = s.sdk as unknown as SdkParticipants;
  const handler = (data: unknown) => cb(participantsFrom(data));
  sdk.subscribe(Events.ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE, handler);
  return () => {
    try {
      sdk.unsubscribe(Events.ACTIVITY_INSTANCE_PARTICIPANTS_UPDATE, handler);
    } catch {
      // ignore
    }
  };
}

export function isInsideDiscord(): boolean {
  return launchIsInsideDiscord();
}

function getDiscordClientId(activitySlug: string): string | undefined {
  return getActivity(activitySlug)?.discordClientId;
}

// React can mount the Activity twice while the first SDK handshake is pending.
const connecting = new Map<string, Promise<DiscordSession | null>>();

export function initDiscord(slug: string): Promise<DiscordSession | null> {
  const existing = connecting.get(slug);
  if (existing) return existing;
  const pending = connectDiscord(slug).finally(() => connecting.delete(slug));
  connecting.set(slug, pending);
  return pending;
}

async function connectDiscord(activitySlug: string): Promise<DiscordSession | null> {
  restoreLaunchParamsToUrl();
  if (!isInsideDiscord()) return null;
  const cached = sessions.get(activitySlug);
  if (cached) return cached;

  const clientId = getDiscordClientId(activitySlug);
  if (!clientId) {
    throw new Error(
      `No Discord client_id configured for activity "${activitySlug}". ` +
        `Set the matching NEXT_PUBLIC_*_DISCORD_CLIENT_ID env in muel-tree.`,
    );
  }

  const sdk = new DiscordSDK(clientId);

  // Gomdori는 클라이언트에서 Supabase(REST·Realtime·Edge Function)를 직접 호출한다.
  // Discord Activity iframe 의 CSP 가 *.supabase.co 직접 호출을 막으므로 Discord
  // 프록시로 우회시킨다. Developer Portal 에 URL Mapping (prefix "/supabase" →
  // target = NEXT_PUBLIC_SUPABASE_URL 의 host) 이 함께 등록돼 있어야 한다.
  // same-origin API 라우트만 쓰는 다른 Activity(weave)는 영향 없음.
  if (getActivity(activitySlug)?.needsSupabaseProxy) {
    try {
      const supabaseHost = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").host;
      if (supabaseHost) {
        patchUrlMappings([{ prefix: "/supabase", target: supabaseHost }]);
      }
    } catch {
      // NEXT_PUBLIC_SUPABASE_URL 미설정 — 프록시 매핑 생략.
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      sdk.ready(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Discord 연결 시간이 초과됐어요. 다시 시도해 주세요.")), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }

  let user: DiscordUser | null = null;
  let accessToken: string | null = null;
  let authError: string | null = null;
  const params = new URLSearchParams(window.location.search);
  const context = {
    guildId: params.get("guild_id"),
    channelId: params.get("channel_id"),
    instanceId: params.get("instance_id"),
  };
  let step = "authorize";
  try {
    // The SDK correlates the AUTHORIZE reply by RPC nonce (the reply has no OAuth state).
    // Keep this one-time verifier in this call only, bound to Discord's S256 challenge.
    const { verifier, challenge } = await createDiscordPkce();
    const { code } = await sdk.commands.authorize({
      client_id: clientId,
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      prompt: "none",
      scope: ["identify"],
    });

    step = "token-exchange";
    const res = await appFetch("/api/discord/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, activitySlug, code_verifier: verifier }),
    });
    if (!res.ok) throw new Error("token exchange failed");
    const { access_token } = await res.json();
    if (typeof access_token !== "string") {
      throw new Error("token exchange returned no access_token");
    }
    accessToken = access_token;

    step = "authenticate";
    const auth = await sdk.commands.authenticate({ access_token });
    user = {
      id: auth.user.id,
      username: auth.user.username,
      avatar: auth.user.avatar ?? null,
    };
  } catch {
    accessToken = null;
    authError = "Discord 인증을 마치지 못했어요. 다시 시도해 주세요.";
    console.warn("[activity] Discord auth failed at", step);
  }

  const session = { sdk, user, accessToken, context, authError };
  if (user && accessToken) sessions.set(activitySlug, session);
  return session;
}
