export type ApiResult<T> = { status: number; data: (T & { error?: string; missing?: string[] }) | null };

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

const ERRORS: Record<string, string> = {
  login_required: "로그인이 만료됐어요. 다시 로그인해 주세요.",
  not_guild_admin: "이 서버의 관리 권한을 확인하지 못했어요. 권한이 바뀌지 않았는지 확인해 주세요.",
  bot_absent: "이 서버에 Muel이 없어요. 먼저 초대해 주세요.",
  bot_unavailable: "Discord에서 서버를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.",
  discord_unavailable: "Discord에서 서버 목록을 받지 못했어요. 잠시 후 다시 시도해 주세요.",
  auth_store_unavailable: "로그인 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.",
  channel_list_unavailable: "채널 목록을 받지 못했어요. 잠시 후 다시 시도해 주세요.",
  channel_not_in_guild: "고른 채널을 찾을 수 없어요. 새로고침한 뒤 다시 골라 주세요.",
  role_not_in_guild: "고른 역할을 찾을 수 없어요. 새로고침한 뒤 다시 골라 주세요.",
  bot_permissions_unknown: "이 채널에서 Muel의 권한을 확인하지 못해 저장하지 않았어요. 잠시 후 다시 시도해 주세요.",
  announcement_preparing: "반복 공지 웹 편집은 준비 중이에요. Discord에서 관리해 주세요.",
  announcement_limit: "반복 공지는 서버당 10개까지예요. 안 쓰는 공지를 먼저 지워 주세요.",
};

/** What went wrong, in words the admin can act on. */
export function errorText(result: ApiResult<unknown>, fallback: string): string {
  if (result.status === 429) return "요청이 잠시 몰렸어요. 1분 뒤에 다시 시도해 주세요.";
  if (result.data?.error === "bot_missing_permissions") {
    return `이 채널에서 Muel의 권한이 부족해요: ${(result.data.missing ?? []).join(", ")}. Discord에서 권한을 준 뒤 다시 저장해 주세요.`;
  }
  return ERRORS[result.data?.error ?? ""] ?? fallback;
}
