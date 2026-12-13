import { listDreams, ownerRoute, privateJson } from "@/lib/owner-route";

export const dynamic = "force-dynamic";
export const GET = ownerRoute(async owner =>
  privateJson({ dreams: await listDreams(owner), memories: [], stats: null, privacyHold: true }));
