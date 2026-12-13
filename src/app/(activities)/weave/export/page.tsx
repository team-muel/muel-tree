"use client";

import { ActivityLayout } from "@/components/ActivityLayout";
import { getActivity } from "@/config/activities";
import { WeaveExport } from "@/components/weave/WeaveExport";

const WEAVE_ACTIVITY = getActivity("weave")!;

export default function WeaveExportPage() {
  return (
    <ActivityLayout activity={WEAVE_ACTIVITY}>
      {(session) => <WeaveExport session={session} />}
    </ActivityLayout>
  );
}
