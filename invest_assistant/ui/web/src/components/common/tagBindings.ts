import type { MarketTag, TagBinding, TagKind } from "../../types/api";

export const tagLabels = { stock: "标的", track: "赛道", hotword: "市场热词" };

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
