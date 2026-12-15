import type { PoolSortKey, PoolStatusKey } from "./stockPoolGroups";
import { DEFAULT_POOL_SORT, DEFAULT_POOL_STATUS } from "./stockPoolGroups";
import type { TrackSortKey, TrackStatusKey } from "./trackLibraryGroups";
import { DEFAULT_TRACK_SORT, DEFAULT_TRACK_STATUS } from "./trackLibraryGroups";

/**
 * 看板的所在位置在离开页面时会被卸载，从标的详情返回时需要回到原来的位置，
 * 所以把它记在模块作用域里（只活在当前 SPA 会话内，不落盘）。
 */
type DashboardViewState = {
  tab: string;
  poolStatus: PoolStatusKey;
  poolSort: PoolSortKey;
  trackStatus: TrackStatusKey;
  trackSort: TrackSortKey;
};

const state: DashboardViewState = {
  tab: "today",
  poolStatus: DEFAULT_POOL_STATUS,
  poolSort: DEFAULT_POOL_SORT,
  trackStatus: DEFAULT_TRACK_STATUS,
  trackSort: DEFAULT_TRACK_SORT
};

// 组合页当前选中的组合，null 为全部；从记调仓页回来要停在原来的组合
let portfolioId: number | null = null;
let portfolioScrollY: number | null = null;

export function rememberDashboardPortfolio(id: number | null) {
  portfolioId = id;
}

export function lastDashboardPortfolio() {
  return portfolioId;
}

export function rememberPortfolioScroll(y: number) {
  portfolioScrollY = Math.max(0, y);
}

export function takePortfolioScroll() {
  const saved = portfolioScrollY;
  portfolioScrollY = null;
  return saved;
}

export function rememberDashboardTab(tab: string) {
  state.tab = tab;
}

export function lastDashboardTab() {
  return state.tab;
}

export function rememberPoolStatus(status: PoolStatusKey) {
  state.poolStatus = status;
}

export function lastPoolStatus() {
  return state.poolStatus;
}

export function rememberPoolSort(sort: PoolSortKey) {
  state.poolSort = sort;
}

export function lastPoolSort() {
  return state.poolSort;
}

export function rememberTrackStatus(status: TrackStatusKey) {
  state.trackStatus = status;
}

export function lastTrackStatus() {
  return state.trackStatus;
}

export function rememberTrackSort(sort: TrackSortKey) {
  state.trackSort = sort;
}

export function lastTrackSort() {
  return state.trackSort;
}

export function resetDashboardViewState() {
  state.tab = "today";
  state.poolStatus = DEFAULT_POOL_STATUS;
  state.poolSort = DEFAULT_POOL_SORT;
  state.trackStatus = DEFAULT_TRACK_STATUS;
  state.trackSort = DEFAULT_TRACK_SORT;
  portfolioId = null;
  portfolioScrollY = null;
}
