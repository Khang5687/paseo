import { create } from "zustand";
import { SCENE_CORNER_RADIUS, type SceneEntryKind } from "./host-model";
import { addSceneEntry, EMPTY_SCENE_NUMBERS, type SceneNumbers } from "./readout";
import type { SceneFailure } from "./runtime/messages";
import type { Street } from "./street-model";

// What the board and the street's web view tell each other. The view lives in a host at the app's
// root (scene-host.tsx), so the board says here where it sits and what it shows, and the host
// brings back his taps and the numbers. Kept in memory only.

export interface SceneRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How the street's page sits in its window. */
export interface SceneFit {
  /** The page's own box: how high, and how far over the window's lower edge. Null fills the window. */
  page: { height: number; bottom: number } | null;
  corners: { top: number; bottom: number };
}

export interface SceneTap {
  target: "chat" | "shop";
  id: string;
}

/** Why the street gave up; it stays away until he picks a graphics level or the app restarts. */
export type SceneBlock = SceneFailure | "crashed";

interface SceneStoreState {
  /** The street's window on the board, in window coordinates; kept after the board closes. */
  slot: SceneRect | null;
  fit: SceneFit;
  /** The street's window is on screen and nothing of the board covers it. */
  shown: boolean;
  /** Board layout and window size, as `wide 1180x820`. */
  layout: string | null;
  boardPressAt: number | null;
  /** The page is drawing over the street's window. */
  live: boolean;
  numbers: SceneNumbers;
  /** The street of now; null until the board has opened. */
  street: Street | null;
  blocked: SceneBlock | null;
  /** The 20 s test was asked for (`wanted`) or runs. */
  test: "none" | "wanted" | "running";
}

/** The page over its whole window, with the corners of the board's other panels. */
export const FILLS_WINDOW: SceneFit = {
  page: null,
  corners: { top: SCENE_CORNER_RADIUS, bottom: SCENE_CORNER_RADIUS },
};

export const useSceneStore = create<SceneStoreState>(() => ({
  slot: null,
  fit: FILLS_WINDOW,
  shown: false,
  layout: null,
  boardPressAt: null,
  live: false,
  numbers: EMPTY_SCENE_NUMBERS,
  street: null,
  blocked: null,
  test: "none",
}));

/** Called by every Board button, so the entry time starts at the press. */
export function markBoardPress(): void {
  useSceneStore.setState({ boardPressAt: performance.now() });
}

/** One write for the window and the page in it, so the page keeps its size while the window moves. */
export function setSceneSlot(slot: SceneRect, layout: string, fit: SceneFit): void {
  const current = useSceneStore.getState().slot;
  if (
    current &&
    current.x === slot.x &&
    current.y === slot.y &&
    current.width === slot.width &&
    current.height === slot.height
  ) {
    useSceneStore.setState({ layout, fit });
    return;
  }
  useSceneStore.setState({ slot, layout, fit });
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

let tapHandler: ((tap: SceneTap) => void) | null = null;

/** The board takes the street's taps while it shows; returns how to stop. */
export function onSceneTap(handler: (tap: SceneTap) => void): () => void {
  tapHandler = handler;
  return () => {
    if (tapHandler === handler) tapHandler = null;
  };
}

export function sendSceneTap(tap: SceneTap): void {
  tapHandler?.(tap);
}

let escapeHandler: (() => void) | null = null;

/** Takes the Escape pressed while the street's page has the keyboard; returns how to stop. */
export function onSceneEscape(handler: () => void): () => void {
  escapeHandler = handler;
  return () => {
    if (escapeHandler === handler) escapeHandler = null;
  };
}

export function sendSceneEscape(): void {
  escapeHandler?.();
}
