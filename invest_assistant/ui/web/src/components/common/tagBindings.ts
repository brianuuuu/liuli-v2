import type { MarketTag, TagBinding, TagKind } from "../../types/api";

export const tagLabels = { stock: "标的", track: "赛道", hotword: "市场热词" };

const tagSourceLabels: Record<string, string> = {
  system: "系统",
  manual: "手动",
  ai: "AI 推荐"
};

export function tagSourceLabel(source?: string | null) {
  if (!source) return "-";
  return tagSourceLabels[source] || source;
}

export type ConsoleTagIdentityFilter = TagKind | "shared" | "unowned";
export type ConsoleTagStatusFilter = "active" | "inactive";

export function filterConsoleTags(
  tags: MarketTag[],
  filters: {
    identity?: ConsoleTagIdentityFilter;
    status?: ConsoleTagStatusFilter;
    query?: string;
  }
) {
  const { identity, status, query } = filters;
  const keyword = query?.trim().toLowerCase() || "";
  return tags.filter((tag) => {
    const types = tag.types ?? [];
    if (identity === "shared" && types.length <= 1) return false;
    if (identity === "unowned" && types.length !== 0) return false;
    if (identity && identity !== "shared" && identity !== "unowned" && !types.includes(identity)) return false;
    if (status === "active" && tag.status !== "active") return false;
    if (status === "inactive" && tag.status === "active") return false;
    if (!keyword) return true;
    if (tag.name.toLowerCase().includes(keyword)) return true;
    if (String(tag.id).includes(keyword)) return true;
    return Boolean(tag.owners?.some((owner) => owner.name.toLowerCase().includes(keyword)));
  });
}

export function tagIdentitySummary(types?: TagKind[]) {
  return types?.length ? types.map((kind) => tagLabels[kind]).join(" / ") : "无归属";
}

export function isActiveBinding(row: TagBinding) {
  return row.status === "active" && row.tag.status === "active";
}

export function preferredTag(tags: MarketTag[], name?: string | null) {
  const key = name?.trim().toLowerCase();
  return tags.find((tag) => tag.name.trim().toLowerCase() === key) ?? tags[0];
}
