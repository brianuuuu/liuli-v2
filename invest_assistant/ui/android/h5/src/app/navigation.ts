export type SectionKey = "dashboard" | "news" | "notes" | "tasks" | "me";

export type NavigationItem<T extends string = string> = {
  key: T;
  label: string;
  path: string;
};

export const rootSections: NavigationItem<SectionKey>[] = [
  { key: "dashboard", label: "看板", path: "/dashboard" },
  { key: "news", label: "资讯", path: "/news" },
  { key: "notes", label: "笔记", path: "/notes" },
  { key: "tasks", label: "待办", path: "/tasks" },
  { key: "me", label: "我的", path: "/me" }
];

export const dashboardTabs = [
  { key: "today", label: "今日" },
  { key: "portfolio", label: "组合" },
  { key: "stock", label: "标的" },
  { key: "track", label: "赛道" },
  { key: "market", label: "市场" }
] as const;

export function sectionForPath(pathname: string, fromSection?: SectionKey | null): SectionKey {
  const direct = rootSections.find(({ path }) => pathname === path || pathname.startsWith(`${path}/`));
  if (direct) return direct.key;
  if (pathname === "/reports" || pathname.startsWith("/reports/")) {
    return fromSection === "me" ? "me" : "dashboard";
  }
  if (pathname.startsWith("/stocks/")) return "dashboard";
  if (pathname.startsWith("/tracks/")) return "dashboard";
  if (pathname.startsWith("/materials/")) return fromSection === "news" ? "news" : "dashboard";
  return "dashboard";
}

export function parentPathForDetail(pathname: string, fromSection?: SectionKey | null): string | null {
  if (/^\/news\/\d+$/.test(pathname)) return "/news";
  if (/^\/notes\/\d+$/.test(pathname)) return "/notes";
  if (/^\/tasks\/alerts\/\d+$/.test(pathname)) return "/tasks";
  if (/^\/tasks\/suggestions\/\d+$/.test(pathname)) return "/tasks";
  if (/^\/stocks\/\d+$/.test(pathname)) return "/dashboard";
  if (/^\/tracks\/\d+$/.test(pathname)) return "/dashboard";
  // 材料详情可从资讯「材料」页签、赛道详情、标的详情进来，按来源决定兜底返回模块。
  if (/^\/materials\/(track|stock)\/\d+$/.test(pathname)) return fromSection === "news" ? "/news" : "/dashboard";
  if (pathname === "/portfolio/trade/new") return "/dashboard";
  if (/^\/reports\/\d+$/.test(pathname)) return "/reports";
  if (pathname === "/reports") return fromSection === "me" ? "/me" : "/dashboard";
  return null;
}
