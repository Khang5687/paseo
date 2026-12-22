import { useEffect } from "react";
import { create } from "zustand";

/**
 * A see-through amber. Strong enough to take the blue edge off white, light enough that grey text
 * on the softer dark's page and cards stays at 4.5:1 (`warm-tint.test.ts`).
 */
export const WARM_TINT_COLOR = "rgba(255, 140, 30, 0.08)";

interface WarmTintState {
  /** The part is on and it is evening. */
  warm: boolean;
  /** Screens on show that must keep their exact colours. */
  holds: number;
  /** Native modals on screen, each a window of its own, by the order they appeared in. */
  windows: readonly number[];
}

export const useWarmTintStore = create<WarmTintState>()(() => ({
  warm: false,
  holds: 0,
  windows: [],
}));

export function setWarmTintWarm(warm: boolean): void {
  useWarmTintStore.setState({ warm });
}

/**
 * Whether the window drawn at `window` shows the tint; `null` is the app's own window. A window
 * lies over the ones before it, so only the topmost draws the tint, or a see-through sheet would
 * show it twice.
 */
export function selectWindowTinted(
  { warm, holds, windows }: WarmTintState,
  window: number | null,
): boolean {
  if (!warm || holds > 0) return false;
  if (window === null) return windows.length === 0;
  return windows.length > 0 && window === Math.max(...windows);
}

let lastWindow = 0;

export function nextWindow(): number {
  lastWindow += 1;
  return lastWindow;
}

/** Counts a modal as a window over the app until the returned function runs. */
export function registerWindow(window: number): () => void {
  useWarmTintStore.setState(({ windows }) => ({ windows: [...windows, window] }));
  return () =>
    useWarmTintStore.setState(({ windows }) => ({
      windows: windows.filter((entry) => entry !== window),
    }));
}

/** Keeps the whole app untinted while the caller is mounted. */
export function useWarmTintHold(): void {
  useEffect(() => {
    useWarmTintStore.setState(({ holds }) => ({ holds: holds + 1 }));
    return () => useWarmTintStore.setState(({ holds }) => ({ holds: holds - 1 }));
  }, []);
}
