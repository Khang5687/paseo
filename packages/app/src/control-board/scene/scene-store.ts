import { create } from "zustand";
import type { SceneEntryKind } from "./host-model";
import { addSceneEntry, EMPTY_SCENE_NUMBERS, type SceneNumbers } from "./readout";

// Where the board wants the scene and what the test has measured. The scene's web view lives in a
// host at the app's root (scene-host.tsx), so the board tells it where to sit through this store.
// Kept in memory only.

export interface SceneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SceneStoreState {
  /** The board's scene window in window coordinates; kept after the board closes. */
  slot: SceneRect | null;
  /** The board's scene window is on screen and nothing of the board covers it. */
  shown: boolean;
  /** Board layout and window size, as `wide 1180x820`. */
  layout: string | null;
  boardPressAt: number | null;
  /** The scene's page is drawing over the board's scene window. */
  live: boolean;
  numbers: SceneNumbers;
}

export const useSceneStore = create<SceneStoreState>(() => ({
  slot: null,
  shown: false,
  layout: null,
  boardPressAt: null,
  live: false,
  numbers: EMPTY_SCENE_NUMBERS,
}));

/** Called by every Board button, so the entry time starts at the press. */
export function markBoardPress(): void {
  useSceneStore.setState({ boardPressAt: performance.now() });
}

export function setSceneSlot(slot: SceneRect, layout: string): void {
  const current = useSceneStore.getState().slot;
  if (
    current &&
    current.x === slot.x &&
    current.y === slot.y &&
    current.width === slot.width &&
    current.height === slot.height
  ) {
    useSceneStore.setState({ layout });
    return;
  }
  useSceneStore.setState({ slot, layout });
}

export function setSceneShown(shown: boolean): void {
  useSceneStore.setState({ shown });
}

export function updateSceneNumbers(update: (numbers: SceneNumbers) => SceneNumbers): void {
  useSceneStore.setState((state) => ({ numbers: update(state.numbers) }));
}

export function recordSceneEntry(kind: SceneEntryKind, ms: number): void {
  updateSceneNumbers((numbers) => addSceneEntry(numbers, kind, Math.round(ms)));
}
