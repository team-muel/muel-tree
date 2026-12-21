import { listNotes, ownerRoute, privateJson } from "@/lib/owner-route";

export const dynamic = "force-dynamic";
export const GET = ownerRoute(async owner => privateJson({ papers: await listNotes(owner, "papers") }));
