"use client";

import { ActivityLayout } from "@/components/ActivityLayout";
import { getActivity } from "@/config/activities";
import { MuelMindView } from "@/components/weave/MuelMindView";

const WEAVE_ACTIVITY = getActivity("weave")!;

export default function WeavePage() {
  return (
    <ActivityLayout activity={WEAVE_ACTIVITY}>
      {(session) => <MuelMindView session={session} />}
    </ActivityLayout>
  );
}
