import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const rankingsSource = readFileSync(new URL("./RankingsSection.tsx", import.meta.url), "utf8");
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./rankingSearch.ts", import.meta.url))],
  bundle: true, write: false, format: "esm"
});
const helper = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const rows = [
  { id: 1, tag_id: 101, rank_no: 1, heat_score: 90, trigger_count: 8, source_count: 3, avg_count: 2, window_type: "24h", stat_time: "2026-06-01T09:30:00", tag: { id: 101, name: "机器人", types: ["track", "hotword"], status: "active" } },
  { id: 2, tag_id: 202, rank_no: 2, heat_score: 70, trigger_count: 6, source_count: 2, avg_count: 1, window_type: "24h", stat_time: "2026-06-01T09:30:00", tag: { id: 202, name: "半导体", types: ["stock"], status: "active" } },
  { id: 3, tag_id: 303, rank_no: 3, heat_score: 50, trigger_count: 4, source_count: 1, avg_count: 1, window_type: "24h", stat_time: "2026-06-01T09:30:00", tag: { id: 303, name: "降息预期", types: ["hotword"], status: "active" } }
];

if (helper.filterRankingRows(rows, "").length !== rows.length) {
  throw new Error("Empty market heat search should keep all ranking rows");
}

if (helper.filterRankingRows(rows, "机器人").map((item) => item.id).join(",") !== "1") {
  throw new Error("Market heat search should match tag names");
}

if (helper.filterRankingRows(rows, "202").map((item) => item.id).join(",") !== "2") {
  throw new Error("Market heat search should match tag ids");
}

if (helper.filterRankingRows(rows, "市场热词").map((item) => item.id).join(",") !== "1,3") {
  throw new Error("Market heat search should match Chinese tag type labels");
}

const unowned = { tag_id: 404, tag: { name: "待分类", types: [] } };
if (helper.filterRankingRows([...rows, unowned], "无归属")[0] !== unowned) {
  throw new Error("Market heat search should match unowned tags by their displayed label");
}

if (!rankingsSource.includes("Input.Search") || !rankingsSource.includes("filterRankingRows")) {
  throw new Error("Market heat toolbar should render a search box and filter ranking rows");
}

if (rankingsSource.includes('title: "统计时间"') || rankingsSource.includes(">查看<")) {
  throw new Error("Market heat rankings table should avoid repeated stat_time column and boxed 查看 buttons");
}

if (!rankingsSource.includes("market-ranking-heat-cell") || !rankingsSource.includes("source_count") || !rankingsSource.includes("compact")) {
  throw new Error("Market heat rankings table should render proportional heat bars, source count, and compact dot identities");
}
