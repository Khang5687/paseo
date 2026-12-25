import { createContext, useContext } from "react";

const FindBarRoomContext = createContext(0);

/** Height at the bottom of the chat that the open find bar covers, in points; 0 while it is closed. */
export const FindBarRoomProvider = FindBarRoomContext.Provider;

export function useFindBarRoom(): number {
  return useContext(FindBarRoomContext);
}

/** The first and last row that show once row `index` is in its place, `above` and `below` its top. */
export function rowsInViewWith(input: {
  index: number;
  rowCount: number;
  heightAt: (index: number) => number;
  above: number;
  below: number;
}): { first: number; last: number } {
  let first = input.index;
  for (let left = input.above; left > 0 && first > 0; left -= input.heightAt(first)) first -= 1;
  let last = input.index;
  let left = input.below - input.heightAt(last);
  for (; left > 0 && last < input.rowCount - 1; left -= input.heightAt(last)) last += 1;
  return { first, last };
}

/** The copy and time row under a message's text. */
const ACTIONS_HEIGHT = 48;
/** The depth is an estimate, and one that is too deep brings the words too near the header. */
const AIM = 0.6;
/** How far down the free area the words of a tall message may be to count as in view already. */
const IN_VIEW = { from: 0.25, to: 0.85 };

/**
 * Where a found message goes: its top at the top of the free area, or, when the message is taller
 * than that area, its words a little under the middle. All in points, measured down the list.
 */
export function placeMatch(input: {
  /** What hides the top of the list: the header, its fade, and the lift of the keyboard. */
  coveredTop: number;
  coveredBottom: number;
  viewportHeight: number;
  /** The row's top in the scrolled content without `topRoom`, and its height. */
  rowTop: number;
  rowHeight: number;
  /** How far down the message's text its words are, 0 to 1. */
  depth: number;
  /** Room already added above the oldest message. */
  topRoom: number;
  contentHeight: number;
  scrollOffset: number;
}): { viewOffset: number; topRoom: number; inView: boolean } {
  const free = Math.max(0, input.viewportHeight - input.coveredTop - input.coveredBottom);
  const isTall = input.rowHeight > free;
  const words = input.depth * (input.rowHeight - ACTIONS_HEIGHT);
  const into = isTall ? Math.max(0, words - free * AIM) : 0;
  // Where the row's top is now, from the top of the free area.
  const top = input.rowTop + input.topRoom - input.scrollOffset - input.coveredTop;
  const inView = isTall
    ? top + words >= free * IN_VIEW.from && top + words <= free * IN_VIEW.to
    : top >= -1 && top + input.rowHeight <= free + 1;
  // The oldest messages cannot scroll below the top of the content, so the content gets room there.
  const topRoom = Math.max(input.topRoom, input.coveredTop - into - input.rowTop);
  // A negative offset may scroll past the end, where the list would bounce.
  const end = Math.max(0, input.contentHeight - input.viewportHeight);
  const pastEnd = Math.min(0, input.rowTop + input.topRoom - end);
  const viewOffset = Math.max(input.coveredTop - into, pastEnd);
  const goal = Math.min(end, Math.max(0, input.rowTop + input.topRoom - viewOffset));
  // Near an end of the chat the words may stay outside the free area; no scroll brings them nearer.
  const isThere = topRoom === input.topRoom && Math.abs(goal - input.scrollOffset) <= 1;
  return { viewOffset, topRoom, inView: inView || isThere };
}
