import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useIsMobile } from "@/hooks/use-mobile";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useIsMobile", () => {
  it("detects a mobile viewport and updates after a viewport change", () => {
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(375);
    let onChange: (() => void) | undefined;
    const removeEventListener = vi.fn();
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn((_event, listener) => {
        if (typeof listener === "function") {
          onChange = () => listener(new Event("change"));
        }
      }),
      removeEventListener,
      dispatchEvent: vi.fn(() => true),
    }));

    const { result, unmount } = renderHook(() => useIsMobile());
    expect(result.current).toBe(true);

    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1024);
    act(() => onChange?.());
    expect(result.current).toBe(false);

    unmount();
    expect(removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
  });
});
