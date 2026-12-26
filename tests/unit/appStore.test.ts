import { describe, expect, it } from "vitest";
import { STORE_VERSION } from "@/store/persistVersion";
import { useAppStore } from "@/store/appStore";

// Papel quente slice 1, criterion 7: light is the default theme. The persisted shape and
// STORE_VERSION do not change: a stored theme still wins over the default.

describe("the theme of the app store", () => {
  it("starts light for a visitor with nothing stored", () => {
    expect(useAppStore.getState().theme).toBe("light");
  });

  it("toggles to dark and back", () => {
    useAppStore.getState().toggleTheme();
    expect(useAppStore.getState().theme).toBe("dark");
    useAppStore.getState().toggleTheme();
    expect(useAppStore.getState().theme).toBe("light");
  });

  it("is still persisted, and the store keeps its version", () => {
    const options = useAppStore.persist.getOptions();
    const kept = options.partialize?.(useAppStore.getState()) as Record<string, unknown>;
    expect(kept).toHaveProperty("theme", "light");
    expect(options.version).toBe(STORE_VERSION);
  });

  it("a stored dark theme overrides the new default on rehydrate", () => {
    const options = useAppStore.persist.getOptions();
    const merged = options.merge?.({ theme: "dark" }, useAppStore.getState()) as { theme: string };
    expect(merged.theme).toBe("dark");
  });
});

// Papel quente slice 3, criterion 27: the minimap is hidden on a fresh load; a toggle shows it.
// The flag is session-only, so the persisted shape and STORE_VERSION do not change.
describe("the minimap flag of the app store", () => {
  it("starts hidden and toggles on and back off", () => {
    expect(useAppStore.getState().minimapVisible).toBe(false);
    useAppStore.getState().toggleMinimap();
    expect(useAppStore.getState().minimapVisible).toBe(true);
    useAppStore.getState().toggleMinimap();
    expect(useAppStore.getState().minimapVisible).toBe(false);
  });

  it("is not persisted, and the persisted keys are unchanged", () => {
    useAppStore.getState().toggleMinimap();
    const kept = useAppStore.persist.getOptions().partialize?.(useAppStore.getState());
    useAppStore.getState().toggleMinimap();
    expect(Object.keys(kept as object).sort()).toEqual([
      "currency",
      "selectedProblemId",
      "step",
      "theme",
    ]);
  });
});

// Redesign phase 2, slice 2, criterion 10: the trace card is closed on a fresh load, a toggle
// opens it, and (like the minimap flag) it is session-only: no STORE_VERSION change.
describe("the trace card flag of the app store", () => {
  it("starts closed and toggles open and back closed", () => {
    expect(useAppStore.getState().traceVisible).toBe(false);
    useAppStore.getState().toggleTrace();
    expect(useAppStore.getState().traceVisible).toBe(true);
    useAppStore.getState().toggleTrace();
    expect(useAppStore.getState().traceVisible).toBe(false);
  });

  it("is not persisted, and the persisted keys are unchanged", () => {
    useAppStore.getState().toggleTrace();
    const kept = useAppStore.persist.getOptions().partialize?.(useAppStore.getState());
    useAppStore.getState().toggleTrace();
    expect(Object.keys(kept as object).sort()).toEqual([
      "currency",
      "selectedProblemId",
      "step",
      "theme",
    ]);
  });
});
