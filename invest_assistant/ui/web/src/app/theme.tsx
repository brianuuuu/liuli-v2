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
  const inputBg = isDark ? "#0d1117" : "#ffffff";
  const inputBorderHover = isDark ? "#384354" : "#b8c7da";
  const inputPlaceholder = isDark ? "#6e7681" : "#94a3b8";
  const inputActiveShadow = isDark ? "0 0 0 2px rgba(68, 147, 248, 0.18)" : "0 0 0 2px rgba(37, 99, 235, 0.14)";
  const sharedInputTokens = {
    colorBgContainer: inputBg,
    colorBorder: colors.border,
    colorText: colors.text,
    colorTextPlaceholder: inputPlaceholder,
    hoverBg: inputBg,
    activeBg: colors.panel,
    hoverBorderColor: inputBorderHover,
    activeBorderColor: colors.accent,
    activeShadow: inputActiveShadow
  };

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
            borderRadius: 4,
            colorPrimary: colors.accent,
            colorBgElevated: colors.panel,
            colorSplit: colors.border,
            colorBgMask: isDark ? "rgba(2, 6, 14, 0.56)" : "rgba(15, 23, 42, 0.28)",
            fontFamily: FONT_FAMILY
          },
          components: {
            // 实心主按钮对齐品牌蓝色阶（深色压低饱和与明度），次级按钮对齐面板色系，统一去掉 antd 默认底部投影
            Button: {
              colorPrimary: colors.fill,
              colorPrimaryHover: colors.fillHover,
              colorPrimaryActive: colors.fillActive,
              primaryColor: colors.fillText,
              primaryShadow: "none",
              defaultShadow: "none",
              dangerShadow: "none",
              defaultBg: isDark ? colors.panelSubtle : colors.panel,
              defaultColor: colors.text2,
              defaultBorderColor: colors.border,
              defaultHoverBg: isDark ? "#252c37" : colors.panelSubtle,
              defaultHoverColor: isDark ? colors.text : colors.accent,
              defaultHoverBorderColor: isDark ? "rgba(68, 147, 248, 0.45)" : colors.accent,
              defaultActiveBg: isDark ? "rgba(68, 147, 248, 0.14)" : "#eff6ff",
              defaultActiveColor: colors.accent,
              defaultActiveBorderColor: colors.accent
            },
            // 表格统一到面板冷灰体系，消除深色下 antd 默认 #141414 纯黑底
            Table: {
              colorBgContainer: colors.panel,
              headerBg: colors.tableHeaderBg,
              headerColor: colors.tableHeaderColor,
              headerSplitColor: colors.border,
              headerSortActiveBg: isDark ? "#222933" : colors.panelSubtle,
              headerSortHoverBg: isDark ? "#27303c" : "#f1f5f9",
              fixedHeaderSortActiveBg: isDark ? "#222933" : colors.panelSubtle,
              bodySortBg: isDark ? "#191f28" : colors.panelSubtle,
              rowHoverBg: colors.tableRowHover,
              rowSelectedBg: colors.tableRowSelected,
              rowSelectedHoverBg: colors.tableRowSelectedHover,
              rowExpandedBg: isDark ? "#191f28" : colors.panelSubtle,
              footerBg: isDark ? colors.tableHeaderBg : colors.panelSubtle,
              footerColor: colors.text2,
              borderColor: colors.borderSoft,
              expandIconBg: colors.panel,
              filterDropdownBg: isDark ? colors.tableHeaderBg : colors.panel,
              filterDropdownMenuBg: isDark ? colors.tableHeaderBg : colors.panel
            },
            Modal: {
              contentBg: colors.panel,
              headerBg: colors.panel,
              footerBg: "transparent",
              titleColor: colors.text
            },
            // 输入框与选择器统一到冷蓝暗灰体系，消除深色下 antd 默认 #141414 纯黑底与 #424242 暖灰框
            Input: {
              ...sharedInputTokens,
              addonBg: colors.panelSubtle
            },
            InputNumber: {
              ...sharedInputTokens,
              addonBg: colors.panelSubtle,
              handleBg: colors.panelSubtle,
              handleBorderColor: colors.border
            },
            Select: {
              selectorBg: inputBg,
              clearBg: inputBg,
              colorBorder: colors.border,
              colorText: colors.text,
              colorTextPlaceholder: inputPlaceholder,
              hoverBorderColor: inputBorderHover,
              activeBorderColor: colors.accent,
              activeOutlineColor: isDark ? "rgba(68, 147, 248, 0.18)" : "rgba(37, 99, 235, 0.14)",
              optionActiveBg: isDark ? "#212833" : "#f1f5f9",
              optionSelectedBg: isDark ? "#1c2c40" : "#eff6ff",
              optionSelectedColor: colors.text
            },
            DatePicker: sharedInputTokens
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
