import { ConfigProvider, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ReactNode } from "react";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { FONT_FAMILY, themeColors } from "./themeColors";

export type ThemeMode = "light" | "dark" | "system";

type ThemeContextValue = {
  mode: ThemeMode;
  resolvedMode: "light" | "dark";
  setMode: (mode: ThemeMode) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);
const storageKey = "liuli.theme.mode";

function getSystemMode(): "light" | "dark" {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function LiuliThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const stored = window.localStorage.getItem(storageKey);
    return stored === "light" || stored === "dark" || stored === "system" ? stored : "light";
  });
  const [systemMode, setSystemMode] = useState<"light" | "dark">(getSystemMode);

  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => setSystemMode(getSystemMode());
    query.addEventListener("change", listener);
    return () => query.removeEventListener("change", listener);
  }, []);

  const resolvedMode = mode === "system" ? systemMode : mode;
  const colors = themeColors(resolvedMode);
  const isDark = resolvedMode === "dark";

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", resolvedMode);
  }, [resolvedMode]);

  const value = useMemo(
    () => ({
      mode,
      resolvedMode,
      setMode(nextMode: ThemeMode) {
        window.localStorage.setItem(storageKey, nextMode);
        setModeState(nextMode);
      }
    }),
    [mode, resolvedMode]
  );

  return (
    <ThemeContext.Provider value={value}>
      <ConfigProvider
        locale={zhCN}
        theme={{
          algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
          token: {
            borderRadius: 6,
            colorPrimary: colors.accent,
            fontFamily: FONT_FAMILY
          },
          components: {
            // 实心主按钮用沉一档的蓝，次级按钮对齐面板色系，统一去掉 antd 默认底部投影
            Button: {
              colorPrimary: colors.fill,
              colorPrimaryHover: colors.fillHover,
              colorPrimaryActive: colors.fillActive,
              primaryShadow: "none",
              defaultShadow: "none",
              dangerShadow: "none",
              defaultBg: isDark ? colors.panelSubtle : colors.panel,
              defaultColor: colors.text2,
              defaultBorderColor: colors.border,
              defaultHoverBg: isDark ? "#2b313a" : colors.panelSubtle,
              defaultHoverColor: isDark ? colors.text : colors.accent,
              defaultHoverBorderColor: isDark ? "rgba(68, 147, 248, 0.45)" : colors.accent,
              defaultActiveBg: isDark ? "rgba(68, 147, 248, 0.14)" : "#eff6ff",
              defaultActiveColor: colors.accent,
              defaultActiveBorderColor: colors.accent
            }
          }
        }}
      >
        <div data-theme={resolvedMode}>{children}</div>
      </ConfigProvider>
    </ThemeContext.Provider>
  );
}

export function useLiuliTheme() {
  const value = useContext(ThemeContext);
  if (!value) {
    throw new Error("useLiuliTheme must be used inside LiuliThemeProvider");
  }
  return value;
}
