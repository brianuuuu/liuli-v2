/**
 * 同步可见视口高度到 CSS 变量 --app-height。
 * 旧版 Android 壳未给 WebView 设 MATCH_PARENT 时，Chromium 会启用 force_zero_layout_height，
 * 导致 100vh / 100dvh 归零，但 visualViewport.height 仍返回真实高度。
 */
export function measureAppViewportHeight(
  win: Pick<Window, "innerHeight" | "visualViewport"> = window
): number | null {
  const visualHeight = win.visualViewport?.height;
  if (typeof visualHeight === "number" && Number.isFinite(visualHeight) && visualHeight > 0) {
    return Math.floor(visualHeight);
  }
  const innerHeight = win.innerHeight;
  if (typeof innerHeight === "number" && Number.isFinite(innerHeight) && innerHeight > 0) {
    return Math.floor(innerHeight);
  }
  return null;
}

export function syncAppViewportHeight(
  win: Window = window,
  root: HTMLElement = document.documentElement
) {
  const apply = () => {
    const height = measureAppViewportHeight(win);
    if (height === null) return;
    const next = `${height}px`;
    if (root.style.getPropertyValue("--app-height") !== next) {
      root.style.setProperty("--app-height", next);
    }
  };
  apply();
  const frame = typeof win.requestAnimationFrame === "function" ? win.requestAnimationFrame(apply) : null;
  win.addEventListener("resize", apply);
  win.visualViewport?.addEventListener("resize", apply);
  return () => {
    if (frame !== null && typeof win.cancelAnimationFrame === "function") win.cancelAnimationFrame(frame);
    win.removeEventListener("resize", apply);
    win.visualViewport?.removeEventListener("resize", apply);
  };
}
