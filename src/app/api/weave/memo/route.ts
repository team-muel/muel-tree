import { z } from "zod";
import { listNotes, ownerRoute, privateJson } from "@/lib/owner-route";

export const dynamic = "force-dynamic";
const memoId = z.uuidv4();
const createMemo = z.object({
  id: memoId, content: z.string().trim().min(2).max(1000), saveToAccount: z.literal(true),
}).strict();

export const GET = ownerRoute(async owner => privateJson({ memos: await listNotes(owner, "memos") }));

export const POST = ownerRoute(async ({ db, uid }, req) => {
  const parsed = createMemo.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return privateJson({ error: "저장 동의와 메모 내용(2~1,000자)을 확인하세요." }, 400);
  const { id, content } = parsed.data;
  const result = await db.from("muel_user_memos").insert({ id, discord_user_id: uid, content })
    .select("id, content, created_at").single();
  if (!result.error) return privateJson({ ok: true, memo: result.data }, 201);
  if (result.error.code !== "23505") throw result.error;
  // A retry after a lost response can acknowledge only the same owner's exact write.
  const previous = await db.from("muel_user_memos").select("id, content, created_at")
    .eq("discord_user_id", uid).eq("id", id).maybeSingle();
  if (previous.error) throw previous.error;
  if (previous.data?.content !== content) return privateJson({ error: "목록을 새로 확인해 주세요." }, 409);
  return privateJson({ ok: true, memo: previous.data });
});

export const DELETE = ownerRoute(async ({ db, uid }, req) => {
  const parsed = z.object({ id: memoId }).strict().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return privateJson({ error: "삭제할 메모를 확인하세요." }, 400);
  const { error } = await db.from("muel_user_memos").delete()
    .eq("discord_user_id", uid).eq("id", parsed.data.id);
  if (error) throw error;
  return privateJson({ ok: true });
});
