import {
  createMemberLeftAdmin, identifyMemberLeftActivity,
  memberLeftGuildAllowed, memberLeftOrigin, submitMemberLeftRequest,
} from "@/lib/muel-member-left-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 35;

// Disabled by default; the matching Bot and service-only migrations must also
// be deployed, and both server allowlists must be verified before activation.
const handlers = createMemberLeftAdmin({
  enabled: () => process.env.MUEL_MEMBER_LEFT_ADMIN_BRIDGE_ENABLED === "true",
  allowedOrigin: memberLeftOrigin,
  allowedGuild: memberLeftGuildAllowed,
  identify: identifyMemberLeftActivity,
  submit: submitMemberLeftRequest,
});
export const GET = handlers.GET;
export const POST = handlers.POST;
