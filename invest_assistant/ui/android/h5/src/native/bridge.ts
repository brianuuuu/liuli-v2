import type { SectionKey } from "../app/navigation";

export type ThemeMode = "light" | "dark" | "system";

export type LiuliNativeApi = {
  setNavigationState?: (section: SectionKey, showBottomBar: boolean, canHandleBack: boolean) => void;
  setTheme?: (mode: ThemeMode) => void;
  setServer?: (url: string) => void;
  openDownloadedFile?: (url: string, filename: string) => void;
  logout?: () => void;
};

declare global {
  interface Window {
    LiuliNative?: LiuliNativeApi;
  }
}

export const nativeBridge = {
  isAvailable() {
    return Boolean(window.LiuliNative);
  },
  setTheme(mode: ThemeMode) {
    window.LiuliNative?.setTheme?.(mode);
  },
  setServer(url: string) {
    window.LiuliNative?.setServer?.(url);
  },
  openDownloadedFile(url: string, filename: string) {
    window.LiuliNative?.openDownloadedFile?.(url, filename);
  },
  logout() {
    window.LiuliNative?.logout?.();
  }
};

export function publishNavigationState(section: SectionKey, showBottomBar: boolean, canHandleBack: boolean) {
  window.LiuliNative?.setNavigationState?.(section, showBottomBar, canHandleBack);
}

export function requestAppBack() {
  window.dispatchEvent(new CustomEvent("liuli:back"));
}

// 根页打开底部弹层时路由没变，仍需告知原生接管系统侧滑返回，优先关闭弹层而不是退出 App。
let modalBackLayers = 0;
const modalBackListeners = new Set<() => void>();

export function activeModalBackLayers() {
  return modalBackLayers;
}

export function registerModalBackLayer() {
  modalBackLayers += 1;
  modalBackListeners.forEach((listener) => listener());
  let released = false;
  return () => {
    if (released) return;
    released = true;
    modalBackLayers = Math.max(0, modalBackLayers - 1);
    modalBackListeners.forEach((listener) => listener());
  };
}

export function subscribeModalBackLayers(listener: () => void) {
  modalBackListeners.add(listener);
  return () => {
    modalBackListeners.delete(listener);
  };
}
