import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { themeColors } from "./themeColors.ts";

const dir = path.dirname(fileURLToPath(import.meta.url));
const themeTsx = fs.readFileSync(path.join(dir, "theme.tsx"), "utf8");
const globalCss = fs.readFileSync(path.resolve(dir, "../styles/global.css"), "utf8");

test("primary button fill tokens align with brand blue across light and dark themes", () => {
  const light = themeColors("light");
  const dark = themeColors("dark");

  assert.equal(light.fill, "#2563eb");
  assert.equal(light.fillHover, "#1d4ed8");
  assert.equal(light.fillActive, "#1e40af");
  assert.equal(light.fillText, "#ffffff");

  assert.equal(dark.fill, "#2452b8");
  assert.equal(dark.fillHover, "#2563eb");
  assert.equal(dark.fillActive, "#1e40af");
  assert.equal(dark.fillText, "#f0f6fc");
  assert.match(themeTsx, /primaryColor:\s*colors\.fillText/);
});

test("dark panel toolbar primary buttons use tinted brand outline while excluding ghost, dangerous, and disabled states", () => {
  assert.match(
    globalCss,
    /\[data-theme="dark"\]\s+:is\(\.data-panel-toolbar,\s*\.stock-detail-panel-toolbar,\s*\.track-detail-panel-toolbar\)\s+\.ant-btn-primary:not\(\.ant-btn-background-ghost\):not\(\.ant-btn-dangerous\):not\(:disabled\):not\(\.ant-btn-disabled\)\s*\{[^}]*border:\s*1px solid rgba\(68,\s*147,\s*248,\s*0\.42\);[^}]*background:\s*rgba\(37,\s*99,\s*235,\s*0\.16\);[^}]*color:\s*#60a5fa;/
  );
  assert.match(
    globalCss,
    /\[data-theme="dark"\]\s+:is\(\.data-panel-toolbar,\s*\.stock-detail-panel-toolbar,\s*\.track-detail-panel-toolbar\)\s+\.ant-btn-primary:not\(\.ant-btn-background-ghost\):not\(\.ant-btn-dangerous\):not\(:disabled\):not\(\.ant-btn-disabled\):hover\s*\{/
  );
  assert.match(
    globalCss,
    /\[data-theme="dark"\]\s+\.ant-btn-primary\.ant-btn-background-ghost:not\(:disabled\):not\(\.ant-btn-disabled\):hover\s*\{/
  );
  assert.match(
    globalCss,
    /\[data-theme="dark"\]\s+\.ant-btn-primary\.ant-btn-background-ghost:not\(:disabled\):not\(\.ant-btn-disabled\):active\s*\{/
  );
});
