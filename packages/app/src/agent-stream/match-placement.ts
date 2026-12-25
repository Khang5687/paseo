import { createContext, useContext } from "react";

const FindBarRoomContext = createContext(0);

/** Height at the bottom of the chat that the open find bar covers, in points; 0 while it is closed. */
export const FindBarRoomProvider = FindBarRoomContext.Provider;

export function useFindBarRoom(): number {
  return useContext(FindBarRoomContext);
}

/** The copy and time row under a message's text. */
const ACTIONS_HEIGHT = 48;
/** The depth is an estimate, and one that is too deep brings the words too near the header. */
const AIM = 0.6;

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
}): { viewOffset: number; topRoom: number } {
  const free = Math.max(0, input.viewportHeight - input.coveredTop - input.coveredBottom);
  const into =
    input.rowHeight > free
      ? Math.max(0, input.depth * (input.rowHeight - ACTIONS_HEIGHT) - free * AIM)
      : 0;
  // The oldest messages cannot scroll below the top of the content, so the content gets room there.
  const topRoom = Math.max(input.topRoom, input.coveredTop - into - input.rowTop);
  // A negative offset may scroll past the end, where the list would bounce.
  const end = Math.max(0, input.contentHeight - input.viewportHeight);
  const pastEnd = Math.min(0, input.rowTop + input.topRoom - end);
  return { viewOffset: Math.max(input.coveredTop - into, pastEnd), topRoom };
}
