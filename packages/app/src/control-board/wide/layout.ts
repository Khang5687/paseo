import type { SceneFit } from "../scene/scene-store";

// The sizes of the wide board (docs/control-board.md, "The wide board"). Pure, so what the street
// takes and what it leaves the chat is tested without a screen.

/** Around the two panels and between them. */
export const WIDE_GAP = 10;
/** The corners of the two panels, and so of the street, which paints over its panel. */
export const PANEL_RADIUS = 16;
/** The chat's name and keys, on the street's lower edge. */
export const HEAD_HEIGHT = 66;

/** A window this narrow is an iPad held upright: the list gives the chat some of its width. */
const NARROW_WINDOW = 900;
const LIST_WIDTH = { narrow: 268, wide: 336 };

/** Under this height the street would leave the chat and its answer box too little. */
const LEAST_WINDOW = 560;
const STREET_SHARE = 0.25;
const STREET_LEAST = 150;
const STREET_MOST = 320;
/** The page sits this much higher than its window, so shops and people show above the name. */
const PAGE_LIFT = 46;
/** While he types: how much of the page is under the window's edge, which shows its street front. */
const PAGE_DROP = 34;

export function isNarrowWindow(width: number): boolean {
  return width <= NARROW_WINDOW;
}

export function listWidth(windowWidth: number): number {
  return isNarrowWindow(windowWidth) ? LIST_WIDTH.narrow : LIST_WIDTH.wide;
}

/** `rest`: over the chat. `typing`: the slice behind the name. `big`: the whole right side. */
export type StreetState = "rest" | "typing" | "big";

export interface StreetWindow {
  /** Null takes all there is. */
  height: number | null;
  fit: SceneFit;
}

/** A low window keeps the plain board. */
export function hasStreetRoom(windowHeight: number): boolean {
  return windowHeight >= LEAST_WINDOW;
}

/**
 * The street's window and how its page sits in it. The page keeps its size between `rest` and
 * `typing`, so nothing is drawn anew while the keyboard moves.
 */
export function streetWindow(state: StreetState, windowHeight: number): StreetWindow {
  const corners = { top: PANEL_RADIUS - 1, bottom: 0 };
  if (state === "big") {
    return {
      height: null,
      fit: { page: null, corners: { top: PANEL_RADIUS - 1, bottom: PANEL_RADIUS - 1 } },
    };
  }
  const rest = Math.round(
    Math.min(STREET_MOST, Math.max(STREET_LEAST, windowHeight * STREET_SHARE)),
  );
  if (state === "typing") {
    return { height: HEAD_HEIGHT, fit: { page: { height: rest, bottom: -PAGE_DROP }, corners } };
  }
  return { height: rest, fit: { page: { height: rest, bottom: PAGE_LIFT }, corners } };
}

/** The answer box never takes more than this of what it shares with the chat. */
export const DOCK_SHARE = 0.64;
