import { listNotes, ownerRoute, privateJson } from "@/lib/owner-route";

export const dynamic = "force-dynamic";
export const GET = ownerRoute(async owner => {
  const [memos, papers] = await Promise.all([listNotes(owner, "memos"), listNotes(owner, "papers")]);
  return privateJson({ memos, papers, memories: [], privacyHold: true });
});
