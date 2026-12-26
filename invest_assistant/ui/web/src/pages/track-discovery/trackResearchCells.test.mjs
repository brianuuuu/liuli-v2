import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const cellsTsx = fs.readFileSync(path.join(dir, "TrackResearchCells.tsx"), "utf8");
const globalCss = fs.readFileSync(path.resolve(dir, "../../styles/global.css"), "utf8");

test("CycleJudgmentCell renders plain semantic text without AntD Tag pills", () => {
  assert.doesNotMatch(cellsTsx, /directionColors/);
  assert.match(cellsTsx, /<span className=\{`track-cycle-direction is-\$\{view\.direction\}`\}>\{directionLabels\[view\.direction\]\}<\/span>/);
  const cycleBlock = cellsTsx.slice(
    cellsTsx.indexOf("export function CycleJudgmentCell"),
    cellsTsx.indexOf("export function CycleJudgments")
  );
  assert.doesNotMatch(cycleBlock, /<Tag\b/);
  assert.match(cycleBlock, /compact \? <span className="track-cell-empty">—<\/span> : <Typography\.Text type="secondary">未覆盖<\/Typography\.Text>/);
});

test("global.css styles track cycle directions as clean text without yellow tags or dashed underlines", () => {
  assert.doesNotMatch(globalCss, /\.track-research-cell\s+\.ant-tag/);
  assert.match(globalCss, /\.track-cycle-direction\.is-positive\s*\{[^}]*color:\s*var\(--ll-up\);/);
  assert.match(globalCss, /\.track-cycle-direction\.is-negative\s*\{[^}]*color:\s*var\(--ll-down\);/);
  assert.match(globalCss, /\.track-cycle-direction\.is-neutral\s*\{[^}]*color:\s*var\(--ll-muted\);/);
  assert.match(globalCss, /\.track-cycle-direction\.is-uncertain\s*\{[^}]*color:\s*var\(--ll-muted\);[^}]*opacity:\s*0\.74;/);
  assert.doesNotMatch(globalCss, /\.track-cycle-direction\.is-uncertain\s*\{[^}]*dashed/);
});

test("Track tables split 六维 and 关注 into separate plain-text columns without amber or pill backgrounds", () => {
  const overviewTsx = fs.readFileSync(path.join(dir, "sections/OverviewSection.tsx"), "utf8");
  const thesesTsx = fs.readFileSync(path.join(dir, "sections/ThesesSection.tsx"), "utf8");
  for (const source of [overviewTsx, thesesTsx]) {
    assert.doesNotMatch(source, /六维评级 \/ 关注/);
    assert.doesNotMatch(source, /TrackGradeTags/);
    assert.match(source, /title:\s*"六维"/);
    assert.match(source, /title:\s*"关注"/);
    assert.match(source, /<TrackScoreCell\b/);
    assert.match(source, /<TrackTierCell\b/);
  }
  const metricBlock = globalCss.slice(
    globalCss.indexOf(".track-metric-text {"),
    globalCss.indexOf(".track-research-cell small,")
  );
  assert.doesNotMatch(metricBlock, /--ll-warn|background:|border:/);
  assert.match(metricBlock, /\.track-metric-text\.is-peak\s*\{[^}]*color:\s*var\(--ll-up\);/);
  assert.match(metricBlock, /\.track-metric-text\.is-strong\s*\{[^}]*color:\s*var\(--ll-accent\);/);
  assert.match(metricBlock, /\.track-metric-text\.is-medium\s*\{[^}]*color:\s*var\(--ll-text\);/);
  assert.match(metricBlock, /\.track-metric-text\.is-weak\s*\{[^}]*color:\s*var\(--ll-muted\);/);
});
