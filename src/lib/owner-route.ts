import { NextRequest, NextResponse } from "next/server";
import { forbiddenOrigin, isAllowedOrigin, requireDiscordUser } from "@/lib/request-security";
import { getServerSupabase } from "@/lib/server-supabase";

export function privateJson(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

// Until guild membership, purpose and consent can be established, never
// resolve a user, read a request body or query the old aggregate RPC.
export async function pausedRoute() {
  return privateJson({ error: "개인정보 보호를 위해 이 기능을 잠시 중단했어요.", code: "privacy_hold" }, 403);
}

type Owner = { uid: string; db: ReturnType<typeof getServerSupabase> };
export function ownerRoute(handle: (owner: Owner, req: NextRequest) => Promise<NextResponse>) {
  return async (req: NextRequest) => {
    if (!isAllowedOrigin(req)) return forbiddenOrigin();
    try {
      const auth = await requireDiscordUser(req);
      if (!auth.ok) return auth.response;
      return await handle({ uid: auth.user.id, db: getServerSupabase() }, req);
    } catch {
      return privateJson({ error: "기록을 처리하지 못했어요. 잠시 후 다시 시도하세요." }, 503);
    }
  };
}

export async function listNotes({ db, uid }: Owner, kind: "memos" | "papers") {
  const [table, column] = kind === "memos"
    ? ["muel_user_memos", "discord_user_id"]
    : ["muel_rolling_papers", "target_id"];
  const { data, error } = await db.from(table).select("id, content, created_at")
    .eq(column, uid).order("created_at", { ascending: false }).order("id");
  if (error) throw error;
  return data ?? [];
}

export async function listDreams({ db, uid }: Owner) {
  const identity = await db.from("muel_profile_identities").select("profile_id")
    .eq("provider", "discord").eq("provider_user_id", uid).maybeSingle();
  if (identity.error) throw identity.error;
  if (!identity.data?.profile_id) return [];
  const { data, error } = await db.from("dreams")
    .select("id, content, emotions, keywords, main_tag, visibility, created_at")
    .eq("muel_profile_id", identity.data.profile_id)
    .order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  return data ?? [];
}
