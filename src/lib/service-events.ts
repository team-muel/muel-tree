import { getServerSupabase } from "@/lib/server-supabase";

// Browser activity telemetry is paused. Only the server payment handler
// records operational outcomes, without attaching an activity or profile.
type PaymentEvent = {
  serviceSlug: "muel";
  eventType: "submitted" | "failed";
  route: "/api/payments/confirm";
  subjectId?: string;
  status?: "ok" | "error";
  metadata: Record<string, unknown>;
};

export async function logServiceEvent(input: PaymentEvent): Promise<void> {
  const { error } = await getServerSupabase().from("service_events").insert({
    service_slug: input.serviceSlug,
    event_type: input.eventType,
    route: input.route,
    subject_id: input.subjectId ?? null,
    status: input.status ?? "ok",
    metadata: input.metadata,
  });
  if (error) console.warn("[service-events] insert failed", error.code);
}
