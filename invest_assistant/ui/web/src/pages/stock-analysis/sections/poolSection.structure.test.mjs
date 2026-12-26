import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const poolTsx = fs.readFileSync(path.join(dir, "PoolSection.tsx"), "utf8");
const globalCss = fs.readFileSync(path.resolve(dir, "../../../styles/global.css"), "utf8");

test("PoolSection keeps StatusTag untouched while upgrading track separator, gap bar, tiers, dates, and toolbar", () => {
  assert.match(poolTsx, /<StatusTag status=\{value\} \/>/);
  assert.match(poolTsx, /stock-pool-track-sep/);
  assert.match(poolTsx, /stock-pool-gap-cell/);
  assert.match(poolTsx, /stock-pool-gap-bar/);
  assert.match(poolTsx, /stock-pool-tier/);
  assert.match(poolTsx, /formatCompactPoolDate/);
  assert.match(poolTsx, /data-panel-toolbar-divider[\s\S]*待研究财报/);
  assert.doesNotMatch(poolTsx, /stock-compare-gap/);
});

test("global.css styles stock pool tiers and diverging gap bars in red/green without amber", () => {
  assert.match(globalCss, /\.stock-pool-tier\.is-peak\s*\{[^}]*color:\s*var\(--ll-up\);/);
  assert.match(globalCss, /\.stock-pool-tier\.is-strong\s*\{[^}]*color:\s*var\(--ll-accent\);/);
  assert.match(globalCss, /\.stock-pool-gap-val\.is-pos\s*\{[^}]*color:\s*var\(--ll-up\);/);
  assert.match(globalCss, /\.stock-pool-gap-val\.is-neg\s*\{[^}]*color:\s*var\(--ll-down\);/);
  assert.match(globalCss, /\.stock-status-dot\.is-candidate\s*\{[^}]*color:\s*var\(--ll-warn\);/);
});
