/** About as long as a double tap takes. */
const SAME_TAP_WINDOW_MS = 400;
/** How far apart two taps of one finger land. */
const SAME_PLACE = 40;
/** Less than this is a button that shrinks while it is pressed. */
const MOVED = 4;
/** How often it looks whether the pressed thing left, and for how long: a host can be slow. */
const LOOK_EVERY_MS = 50;
const LOOK_FOR_MS = 5000;

export interface Point {
  x: number;
  y: number;
}

/** A view on the screen: a DOM element, or React Native's own with the same methods. */
export interface PressedView {
  contains(other: PressedView): boolean;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
}

interface Press {
  view: PressedView;
  point: Point;
  corner: Point;
  /** When the view was seen to have left its place; null while it is still there. */
  movedAt: number | null;
}

/**
 * Keeps a quick second press from landing on what has just come under the finger. When the thing
 * he pressed leaves or moves, a press in the same place is ignored for the length of a double tap,
 * unless it is on that same thing. Every other press works at once.
 *
 * It looks at the one view he pressed last and not at a list of cards, so it also knows the
 * buttons inside a plugin's own cards.
 */
export class MovedPressGuard {
  private last: Press | null = null;
  private looking: ReturnType<typeof setInterval> | null = null;

  /** A finger or button goes down on `view`. True when the press has to be ignored. */
  pressed(view: PressedView, point: Point): boolean {
    this.look();
    const last = this.last;
    if (last && last.movedAt !== null && this.isMeantForLast(last, view, point)) {
      // While he hammers on, none of it is meant for the new thing.
      last.movedAt = performance.now();
      return true;
    }
    this.forget();
    const { x, y, width } = view.getBoundingClientRect();
    // Words inside a text have no box of their own on a phone: nothing to see leave.
    if (width === 0) return false;
    this.last = { view, point, corner: { x, y }, movedAt: null };
    const until = performance.now() + LOOK_FOR_MS;
    this.looking = setInterval(() => {
      this.look();
      if (performance.now() > until) this.stopLooking();
    }, LOOK_EVERY_MS);
    return false;
  }

  /** The finger scrolls, or the page is gone: what it was on tells nothing any more. */
  forget(): void {
    this.stopLooking();
    this.last = null;
  }

  private isMeantForLast(last: Press, view: PressedView, point: Point): boolean {
    return (
      performance.now() - last.movedAt! < SAME_TAP_WINDOW_MS &&
      Math.hypot(point.x - last.point.x, point.y - last.point.y) <= SAME_PLACE &&
      !last.view.contains(view) &&
      !view.contains(last.view)
    );
  }

  private look(): void {
    const last = this.last;
    if (!last || last.movedAt !== null) return;
    const { x, y, width } = last.view.getBoundingClientRect();
    const isThere =
      width > 0 && Math.abs(x - last.corner.x) < MOVED && Math.abs(y - last.corner.y) < MOVED;
    if (isThere) return;
    last.movedAt = performance.now();
    this.stopLooking();
  }

  private stopLooking(): void {
    if (this.looking !== null) clearInterval(this.looking);
    this.looking = null;
  }
}
