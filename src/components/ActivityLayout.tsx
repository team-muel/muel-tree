"use client";

import { useEffect, useRef, useState } from "react";
import { initDiscord, subscribeInstanceParticipants, getInstanceParticipants, type DiscordUser, type InstanceParticipant } from "@/lib/discord";
import { ActivityBootScreen } from "@/components/ActivityBootScreen";
import type { MuelActivity } from "@/config/activities";

export type ActivitySession = {
  discordUser: DiscordUser | null;
  hasDiscordAuth: boolean;
  accessToken: string | null;
  activityContext: Record<string, string | null>;
  instanceParticipants: InstanceParticipant[];
};

type Props = {
  activity: MuelActivity;
  children: (session: ActivitySession) => React.ReactNode;
};

export function ActivityLayout({ activity, children }: Props) {
  const [discordUser, setDiscordUser] = useState<DiscordUser | null>(null);
  const [hasDiscordAuth, setHasDiscordAuth] = useState(false);
  const accessToken = useRef<string | null>(null);
  const activityContext = useRef<Record<string, string | null>>({});
  const [attempt, retry] = useState(0);
  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [instanceParticipants, setInstanceParticipants] = useState<InstanceParticipant[]>([]);
  useEffect(() => {
    let disposed = false;
    let unsubscribeParticipants: (() => void) | null = null;

    initDiscord(activity.slug)
      .then((session) => {
        if (disposed) return;

        if (session?.accessToken) {
          accessToken.current = session.accessToken;
          activityContext.current = session.context;
          setHasDiscordAuth(true);

          if (activity.slug === "gomdori-mafia") {
            getInstanceParticipants(activity.slug)
              .then((participants) => {
                if (!disposed) setInstanceParticipants(participants);
              })
              .catch(() => {});

            unsubscribeParticipants = subscribeInstanceParticipants(
              activity.slug,
              (participants) => {
                if (!disposed) setInstanceParticipants(participants);
              },
            );
          }
        }
        if (session?.user) setDiscordUser(session.user);
        if (session && !session.accessToken && session.authError) {
          setInitError(session.authError);
        }
      })
      .catch(() => {
        if (!disposed) {
          setInitError("Discord에 연결하지 못했어요. 네트워크를 확인해 주세요.");
        }
      })
      .finally(() => {
        if (!disposed) setReady(true);
      });

    return () => {
      disposed = true;
      unsubscribeParticipants?.();
    };
  }, [activity.slug, attempt]);

  const session: ActivitySession = {
    discordUser,
    hasDiscordAuth,
    accessToken: accessToken.current,
    activityContext: activityContext.current,
    instanceParticipants,
  };

  return (
    <div className={activity.slug === "weave" ? "relative h-dvh w-full overflow-auto bg-[#100f19]" : "w-screen h-screen relative overflow-hidden"}>
      {/* Activity 전용 부트 화면(activities.boot — Gomdori = 키 아트), 미지정은 실타래 폴백. */}
      {!ready && (
        <div className="pointer-events-none absolute inset-0 z-10">
          <ActivityBootScreen boot={activity.boot} label="불러오는 중..." />
        </div>
      )}

      {ready && (initError ? (
        <div role="alert" className="flex h-full flex-col items-center justify-center gap-5 bg-[#100f19] px-6 text-center text-white">
          <p>{initError}</p>
          <button type="button" className="rounded-lg bg-white px-5 py-3 text-black"
            onClick={() => { setInitError(null); setReady(false); retry(n => n + 1); }}>
            다시 연결
          </button>
        </div>
      ) : children(session))}
    </div>
  );
}
