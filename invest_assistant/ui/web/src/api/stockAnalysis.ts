import type { Page, StockCompareGroup, StockDailyBar, StockDashboard, StockDetail, StockPoolItem, StockScoreComparisonItem, StockScoreSnapshot, StockTrackRelation, StockTrendComparisonItem, StockTrendSnapshot, StockValuationComparisonItem, TagBinding, TagBindingPayload, StockMaterial, StockMaterialPayload, TrendEvaluationRead } from "../types/api";
import { apiClient } from "./client";

export type StockPoolPayload = {
  stock_id: number;
  status?: string;
  source?: string;
  reason?: string | null;
  track_ids?: number[];
};

export type StockScorePayload = {
  report_time: string;
  researcher_code?: string | null;
  business_moat_score?: number;
  management_score?: number;
  governance_score?: number;
  strategy_score?: number;
  certainty_score?: number;
  growth_score?: number;
  total_score?: number;
  investment_level?: string | null;
  core_logic?: string | null;
  primary_risk?: string | null;
};

export type CompareGroupPayload = {
  name: string;
  track_id?: number | null;
  stock_ids: string;
  description?: string | null;
};

export type StockTrackRelationPayload = {
  track_id: number;
  relation_type?: string | null;
  conviction?: number;
  reason?: string | null;
  status?: string;
};

export type PageParams = {
  limit?: number;
  offset?: number;
};

export type StockPoolListParams = {
  q?: string;
  limit?: number;
  /** 归档是软删除后的回收站，只有显式传 archived 才会返回。 */
  status?: string;
};

export type StockMaterialListParams = PageParams & {
  status?: string;
  stock_id?: number;
};

export async function getStockDashboard(stockId?: number | null): Promise<StockDashboard> {
  const response = await apiClient.get<StockDashboard>("/api/stock-analysis/dashboard", {
    params: stockId ? { stock_id: stockId } : undefined,
  });
  return response.data;
}

export async function getStockDetail(stockId: number): Promise<StockDetail> {
  const response = await apiClient.get<StockDetail>(`/api/stock-analysis/stocks/${stockId}/detail`);
  return response.data;
}

export type StockDailyBarsParams = {
  start_date?: string;
  end_date?: string;
  refresh?: boolean;
};

export async function getStockDailyBars(stockId: number, params: StockDailyBarsParams = {}): Promise<StockDailyBar[]> {
  const response = await apiClient.get<StockDailyBar[]>(`/api/stock-analysis/stocks/${stockId}/daily-bars`, { params });
  return response.data;
}

export async function listStockPool(params: StockPoolListParams = {}): Promise<StockPoolItem[]> {
  const response = await apiClient.get<StockPoolItem[]>("/api/stock-analysis/pool", { params });
  return response.data;
}

export async function searchStockPool(keyword: string, limit = 8): Promise<StockPoolItem[]> {
  const q = keyword.trim();
  if (!q) return [];
  return listStockPool({ q, limit });
}

export async function createStockPoolItem(payload: StockPoolPayload) {
  const response = await apiClient.post<StockPoolItem & { reused: boolean }>("/api/stock-analysis/pool", payload);
  return response.data;
}

export async function updateStockPoolItem(poolId: number, payload: StockPoolPayload): Promise<StockPoolItem> {
  const response = await apiClient.put<StockPoolItem>(`/api/stock-analysis/pool/${poolId}`, payload);
  return response.data;
}

export async function listStockCandidates(): Promise<StockPoolItem[]> {
  const response = await apiClient.get<StockPoolItem[]>("/api/stock-analysis/candidates");
  return response.data;
}

export async function listStockScores(stockId: number): Promise<StockScoreSnapshot[]> {
  const response = await apiClient.get<StockScoreSnapshot[]>(`/api/stock-analysis/stocks/${stockId}/scores`);
  return response.data;
}

export async function createStockScore(stockId: number, payload: StockScorePayload): Promise<StockScoreSnapshot> {
  const response = await apiClient.post<StockScoreSnapshot>(`/api/stock-analysis/stocks/${stockId}/scores`, payload);
  return response.data;
}

export async function deleteStockScore(scoreId: number): Promise<{ deleted: boolean }> {
  const response = await apiClient.delete<{ deleted: boolean }>(`/api/stock-analysis/scores/${scoreId}`);
  return response.data;
}

export async function listStockTrends(stockId: number): Promise<StockTrendSnapshot[]> {
  const response = await apiClient.get<StockTrendSnapshot[]>(`/api/stock-analysis/stocks/${stockId}/trends`);
  return response.data;
}

export async function deleteStockTrend(trendId: number): Promise<{ deleted: boolean }> {
  const response = await apiClient.delete<{ deleted: boolean }>(`/api/stock-analysis/trends/${trendId}`);
  return response.data;
}

export async function listStockScoreComparison(): Promise<StockScoreComparisonItem[]> {
  const response = await apiClient.get<StockScoreComparisonItem[]>("/api/stock-analysis/score-comparison");
  return response.data;
}

export async function listStockTrendComparison(): Promise<StockTrendComparisonItem[]> {
  const response = await apiClient.get<StockTrendComparisonItem[]>("/api/stock-analysis/trend-comparison");
  return response.data;
}

export type TrendEvaluationParams = {
  researcher_code?: string;
  weeks?: number;
  validity_days?: number;
};

export async function getTrendEvaluation(params: TrendEvaluationParams = {}): Promise<TrendEvaluationRead> {
  const response = await apiClient.get<TrendEvaluationRead>("/api/stock-analysis/trend-evaluation", { params });
  return response.data;
}

export async function listStockValuationComparison(): Promise<StockValuationComparisonItem[]> {
  const response = await apiClient.get<StockValuationComparisonItem[]>("/api/stock-analysis/valuation-comparison");
  return response.data;
}

export async function listCompareGroups(): Promise<StockCompareGroup[]> {
  const response = await apiClient.get<StockCompareGroup[]>("/api/stock-analysis/compare-groups");
  return response.data;
}

export async function createCompareGroup(payload: CompareGroupPayload): Promise<StockCompareGroup> {
  const response = await apiClient.post<StockCompareGroup>("/api/stock-analysis/compare-groups", payload);
  return response.data;
}

export async function listStockReports(): Promise<Record<string, unknown>[]> {
  const response = await apiClient.get<Record<string, unknown>[]>("/api/stock-analysis/reports");
  return response.data;
}

export async function listStockTrackRelations(stockId: number): Promise<StockTrackRelation[]> {
  const response = await apiClient.get<StockTrackRelation[]>(`/api/stock-analysis/stocks/${stockId}/tracks`);
  return response.data;
}

export async function restoreStockTag(ownerId: number, relationId: number): Promise<void> {
  await apiClient.post(`/api/stock-analysis/stocks/${ownerId}/tag-relations/${relationId}/restore`);
}

export async function unbindStockTag(relationId: number): Promise<void> {
  await apiClient.delete(`/api/stock-analysis/stocks/tag-relations/${relationId}`);
}

export async function bindStockTag(stockId: number, payload: TagBindingPayload): Promise<TagBinding> {
  const response = await apiClient.post<TagBinding>(`/api/stock-analysis/stocks/${stockId}/tags`, payload);
  return response.data;
}

export async function bindStockTrackRelation(stockId: number, payload: StockTrackRelationPayload): Promise<StockTrackRelation> {
  const response = await apiClient.post<StockTrackRelation>(`/api/stock-analysis/stocks/${stockId}/tracks`, payload);
  return response.data;
}

export async function updateStockTrackRelation(relationId: number, payload: Partial<StockTrackRelationPayload>): Promise<StockTrackRelation> {
  const response = await apiClient.put<StockTrackRelation>(`/api/stock-analysis/track-relations/${relationId}`, payload);
  return response.data;
}

export async function disableStockTrackRelation(relationId: number): Promise<StockTrackRelation> {
  const response = await apiClient.delete<StockTrackRelation>(`/api/stock-analysis/track-relations/${relationId}`);
  return response.data;
}

export async function listAllStockMaterials(params: StockMaterialListParams = {}): Promise<Page<StockMaterial>> {
  const response = await apiClient.get<Page<StockMaterial>>("/api/stock-analysis/materials", { params });
  return response.data;
}

export async function listStockMaterials(stockId: number, params: StockMaterialListParams = {}): Promise<Page<StockMaterial>> {
  const response = await apiClient.get<Page<StockMaterial>>(`/api/stock-analysis/stocks/${stockId}/materials`, { params });
  return response.data;
}

export async function createStockMaterial(stockId: number, payload: StockMaterialPayload): Promise<StockMaterial> {
  const response = await apiClient.post<StockMaterial>(`/api/stock-analysis/stocks/${stockId}/materials`, payload);
  return response.data;
}

export async function updateStockMaterial(materialId: number, payload: Partial<StockMaterialPayload>): Promise<StockMaterial> {
  const response = await apiClient.put<StockMaterial>(`/api/stock-analysis/materials/${materialId}`, payload);
  return response.data;
}
