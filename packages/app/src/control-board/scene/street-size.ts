// How high the street is on a phone (docs/control-board.md, "The street"): a strip, or the whole
// screen. The wide board's street is `wide/layout.ts`.

/** A strip: shop fronts and the people in them. */
export const STREET_SMALL_HEIGHT = 120;
/** The bar under the street, with the size key. */
export const STREET_BAR_HEIGHT = 32;

/** The street's own height in a room that also holds its bar. */
export function streetHeight(full: boolean, room: number): number {
  return full ? Math.max(STREET_SMALL_HEIGHT, room - STREET_BAR_HEIGHT) : STREET_SMALL_HEIGHT;
}
