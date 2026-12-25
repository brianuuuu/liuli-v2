import type { TagHeat } from "../../../types/api";
import { tagLabels } from "../../../components/common/tagBindings";

export function filterRankingRows(rows: TagHeat[], query: string): TagHeat[] {
  const keyword = query.trim().toLowerCase();
  if (!keyword) return rows;

  return rows.filter((item) => {
    const types = item.tag?.types ?? [];
    const searchable = [
      item.tag?.name,
      item.tag_id,
      item.rank_no,
      ...(types.length ? types.flatMap((kind) => [kind, tagLabels[kind]]) : ["无归属"])
    ]
      .filter((value) => value !== undefined && value !== null)
      .join(" ")
      .toLowerCase();

    return searchable.includes(keyword);
  });
}
