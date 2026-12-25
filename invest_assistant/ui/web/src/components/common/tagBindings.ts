import type { MarketTag, TagBinding } from "../../types/api";

export const tagLabels = { stock: "标的", track: "赛道", hotword: "市场热词" };

export function isActiveBinding(row: TagBinding) {
  return row.status === "active" && row.tag.status === "active";
}

export function preferredTag(tags: MarketTag[], name?: string | null) {
  const key = name?.trim().toLowerCase();
  return tags.find((tag) => tag.name.trim().toLowerCase() === key) ?? tags[0];
}
