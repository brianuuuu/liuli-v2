import type { NewsTab } from "../api/filters";
import type { MaterialOwner } from "../components/MaterialCard";
import { createReturnSlot } from "../components/listReturn";

export const DEFAULT_NEWS_MATERIAL_OWNER: MaterialOwner = "stock";

export const NEWS_MATERIAL_VIEWS: { value: MaterialOwner; label: string }[] = [
  { value: "stock", label: "标的" },
  { value: "track", label: "赛道" }
];

/**
 * 资讯页进详情时会被卸载，返回要回到原页签、原作者筛选、原材料类型和原条目位置，
 * 所以记在模块作用域里（只活在当前 SPA 会话内，不落盘）。
 */
const state: { tab: NewsTab; author: string; materialOwner: MaterialOwner } = {
  tab: "all",
  author: "",
  materialOwner: DEFAULT_NEWS_MATERIAL_OWNER
};

export const newsReturn = createReturnSlot<NewsTab>();

export function lastNewsTab() {
  return state.tab;
}

export function rememberNewsTab(tab: NewsTab) {
  state.tab = tab;
}

export function lastNewsAuthor() {
  return state.author;
}

export function rememberNewsAuthor(author: string) {
  state.author = author;
}

export function lastNewsMaterialOwner() {
  return state.materialOwner;
}

export function rememberNewsMaterialOwner(owner: MaterialOwner) {
  state.materialOwner = owner;
}

export function resetNewsViewState() {
  state.tab = "all";
  state.author = "";
  state.materialOwner = DEFAULT_NEWS_MATERIAL_OWNER;
  newsReturn.reset();
}
