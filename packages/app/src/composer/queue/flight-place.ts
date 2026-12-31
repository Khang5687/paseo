import type { Bounds } from "@/composer/bounds";

/** The copy starts a little smaller, as something let go of, and never from nothing. */
export const START_SCALE = 0.9;

export interface Flight {
  id: string;
  /** The message's first words. */
  words: string;
  /** The Send button, and the pill's place, in the window. */
  from: Bounds;
  to: Bounds;
}

/** Where the copy ends, and how far from there it starts. */
export interface FlightPlace {
  stand: { left: number; top: number; height: number };
  awayX: number;
  awayY: number;
}

/** `corner` is where the copy is laid out before it flies, and how wide it is. */
export function placeFlight({ from, to }: Flight, { x, y, width }: Bounds): FlightPlace {
  // Its end lies on Send, as if the button itself were let go.
  const startX = from.x + from.width - (width * START_SCALE) / 2;
  const startY = from.y + from.height / 2;
  return {
    stand: { left: to.x - x, top: to.y - y, height: to.height },
    awayX: startX - (to.x + width / 2),
    awayY: startY - (to.y + to.height / 2),
  };
}
