import { afterEach, describe, expect, it, vi } from "vitest";
import { nativeBridge, publishNavigationState } from "../src/native/bridge";
import { measureAppViewportHeight, syncAppViewportHeight } from "../src/native/viewportHeight";

describe("native bridge", () => {
  afterEach(() => {
    delete window.LiuliNative;
  });

  it("publishes the selected section and bottom navigation visibility", () => {
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };

    publishNavigationState("news", true, false);

    expect(setNavigationState).toHaveBeenCalledWith("news", true, false);
  });

  it("publishes whether Android should delegate the system back action to H5", () => {
    const setNavigationState = vi.fn();
    window.LiuliNative = { setNavigationState };

    publishNavigationState("tasks", true, true);

    expect(setNavigationState).toHaveBeenCalledWith("tasks", true, true);
  });

  it("remains safe in a normal mobile browser without an Android bridge", () => {
    expect(() => publishNavigationState("dashboard", true, false)).not.toThrow();
    expect(nativeBridge.isAvailable()).toBe(false);
  });
});

describe("app viewport height sync", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--app-height");
  });

  it("prefers visualViewport.height when layout innerHeight collapses to zero", () => {
    expect(
      measureAppViewportHeight({
        innerHeight: 0,
        visualViewport: { height: 704.8 } as VisualViewport
      })
    ).toBe(704);
  });

  it("falls back to innerHeight when visualViewport is unavailable", () => {
    expect(measureAppViewportHeight({ innerHeight: 812.6, visualViewport: null })).toBe(812);
    expect(measureAppViewportHeight({ innerHeight: 0, visualViewport: null })).toBeNull();
  });

  it("syncs --app-height initially and on visualViewport resize", () => {
    const listeners = new Map<string, Set<EventListener>>();
    const visualViewport = {
      height: 761.4,
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      }
    };
    const fakeWindow = {
      innerHeight: 0,
      visualViewport,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn()
    } as unknown as Window;

    const cleanup = syncAppViewportHeight(fakeWindow, document.documentElement);
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("761px");

    visualViewport.height = 705.2;
    listeners.get("resize")?.forEach((fn) => fn(new Event("resize")));
    expect(document.documentElement.style.getPropertyValue("--app-height")).toBe("705px");

    cleanup();
    expect(listeners.get("resize")?.size).toBe(0);
  });
});
