export type ServiceStatus = "live" | "beta" | "planned";

export type MuelService = {
  slug: "muel" | "gomdori" | "weave" | "server";
  name: string;
  label: string;
  href: string;
  route: string | null;
  status: ServiceStatus;
  statusLabel: string;
  operatingModel: string;
  description: string;
  sectionClassName: string;
  badgeLight?: boolean;
  primaryAction: {
    label: string;
    href: string | null;
  };
  note?: string;
  managementAction?: { label: string; href: string };
};

export const services = [
  {
    slug: "muel",
    name: "Muel",
    label: "Bot",
    href: "#muel",
    route: null,
    status: "beta",
    statusLabel: "베타",
    operatingModel: "Discord Bot + Supabase",
    description: "Discord에서 @Muel을 부르고 질문해 보세요. 긴 공지를 두 줄로 줄이거나, 처음 보는 용어를 예시와 함께 설명해 드려요.",
    sectionClassName:
      "bg-linear-to-br from-[#a2e61d] to-[#ffde90] text-ink",
    badgeLight: true,
    primaryAction: { label: "Discord에서 @Muel 멘션", href: null },
    managementAction: { label: "관리 공간 (준비 중)", href: "/muel/admin" },
    note: "최근 대화는 자동으로 읽지 않아요. 필요한 내용만 질문에 넣고, 개인 정보는 빼 주세요. 처리 안내는 @Muel 개인정보로 확인하세요.",
  },
  {
    slug: "gomdori",
    name: "Gomdori",
    label: "Game",
    href: "#gomdori",
    route: "/game",
    status: "beta",
    statusLabel: "베타",
    operatingModel: "Discord Activity + Supabase",
    description: "커뮤니티 멤버가 Discord 음성 채널에 모여 함께 시작하는 비대칭 추리 게임입니다. 천사와 악마, 누가 거짓말을 하고 있을까요.",
    sectionClassName: "bg-[#0a0a0a] text-white",
    primaryAction: { label: "Gomdori 열기", href: "/game" },
    note: "Discord 음성 채널에서 친구들과 모여 Gomdori를 실행하세요. 로비에서 참가자를 확인한 뒤 게임을 시작할 수 있어요.",
  },
  {
    slug: "weave",
    name: "Weave",
    label: "Activity",
    href: "#weave",
    route: "/weave",
    status: "beta",
    statusLabel: "베타",
    operatingModel: "Discord Activity",
    description: "직접 쓴 메모부터 친구가 남겨 준 한 줄까지. Discord 계정으로 내 기록을 열고 PDF로 간직하세요.",
    sectionClassName:
      "bg-linear-to-br from-[#5B21B6] to-[#DB2777] text-white",
    primaryAction: { label: "Weave 열기", href: "/weave" },
    note: "내 메모는 직접 저장하고 삭제할 수 있어요. 자동 기억과 서버 통계는 잠시 중단했어요.",
  },
  {
    slug: "server",
    name: "Server",
    label: "Discord",
    href: "#server",
    route: null,
    status: "live",
    statusLabel: "운영 중",
    operatingModel: "Discord Server + Supabase",
    description: "좋아하는 채널의 새 영상과 커뮤니티 소식을 Discord에서 받아 보세요. /구독에서 영상과 게시글을 따로 선택할 수 있어요.",
    sectionClassName: "bg-[#1e2433] text-white",
    primaryAction: { label: "서버 안에서 사용", href: null },
    note: "다 같이 볼 소식은 서버 채널에서, 혼자 받을 소식은 Muel과의 DM에서 등록하세요.",
  },
] satisfies MuelService[];

export const navigationItems = [
  { label: "Home", href: "/" },
  { label: "Team", href: "#team" },
  ...services.map(({ name, href }) => ({ label: name, href })),
];

export const teamUpdates = [
  { date: "2026년 12월", category: "Muel", text: "질문과 개인 기록을 어떻게 처리하는지 확인하세요", href: "/privacy" },
  { date: "2026년 12월", category: "Weave", text: "내 메모와 받은 롤링페이퍼를 PDF로 간직하세요", href: "#weave" },
  { date: "2026년 12월", category: "Discord", text: "새 영상과 커뮤니티 소식, 받을 곳을 직접 선택하세요", href: "#server" },
];

export const footerLinks = [
  { label: "개인정보 처리방침", href: "/privacy" },
  { label: "이용약관", href: "/terms" },
  { label: "Muel", href: "#muel" },
  { label: "Gomdori", href: "#gomdori" },
  { label: "Weave", href: "/weave" },
  { label: "Server", href: "#server" },
];
