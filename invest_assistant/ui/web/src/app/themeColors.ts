type ResolvedThemeMode = "light" | "dark";

/**
 * 图表和 antd 用的主题色，取值与 global.css 里同名的 --ll-* 变量一致（text2 是图表专用的次级文字色）。
 * fill* 是实心按钮底色：accent 适合做文字和选中态，直接当底色在深色下太亮、白字发虚。
 * DOM 上直接写 var(--ll-*)；ECharts 画在 canvas 上读不到 CSS 变量，才从这里取。
 * 改色时两边一起改。
 */
const palettes = {
  light: {
    panel: "#ffffff",
    panelSubtle: "#f8fafc",
    text: "#0f172a",
    text2: "#334155",
    muted: "#64748b",
    border: "#dce4ee",
    borderSoft: "#e8eef5",
    accent: "#2563eb",
    up: "#b42318",
    down: "#047857",
    fill: "#2563eb",
    fillHover: "#1d4ed8",
    fillActive: "#1e40af",
    fillText: "#ffffff",
    tableHeaderBg: "#f8fafc",
    tableHeaderColor: "#64748b",
    tableRowHover: "#f3f6fa",
    tableRowSelected: "#eff6ff",
    tableRowSelectedHover: "#dbeafe"
  },
  dark: {
    panel: "#161b22",
    panelSubtle: "#1c2129",
    text: "#e6edf3",
    text2: "#c9d1d9",
    muted: "#8b949e",
    border: "#262c36",
    borderSoft: "#1f252e",
    accent: "#4493f8",
    up: "#f87171",
    down: "#34d399",
    fill: "#2452b8",
    fillHover: "#2563eb",
    fillActive: "#1e40af",
    fillText: "#f0f6fc",
    tableHeaderBg: "#1c222b",
    tableHeaderColor: "#9aa4b2",
    tableRowHover: "#1f2630",
    tableRowSelected: "#1c2c40",
    tableRowSelectedHover: "#1f324b"
  }
};

export function themeColors(mode: ResolvedThemeMode) {
  return palettes[mode];
}

/** antd 组件的字体栈，与 global.css :root 保持一致 */
export const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif';
