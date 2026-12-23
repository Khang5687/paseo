// How much of the board the street takes (docs/control-board.md, "The street"). Pure, so his
// drag against the board's own shrinking is tested without a screen.

export type StreetSize = "small" | "half" | "full";

/** A strip: shop fronts and the people in them. */
export const STREET_SMALL_HEIGHT = 120;
/** The bar under the street: the grip and the size key. */
export const STREET_BAR_HEIGHT = 32;

/**
 * "Half" of the room, the bar included. A tall window has the board's counts and lists under the
 * question too, so it gives the street less.
 */
const HALF_SHARE = { wide: 0.4, tall: 0.35 };
/** Under this the strip alone would push the question's card out of a wide board. */
const LEAST_ROOM = 560;
/** Air between the question's card and the edge of what shows of it. */
const ASK_GAP = 8;

/**
 * A size he picked himself, and what it holds against: the question's need for room while chats
 * wait, or also the round's own shrink when he picked it during one.
 */
export type OwnPick = "question" | "round" | null;

export interface StreetRoom {
  height: number;
  /** Taller than it is wide. */
  tall: boolean;
}

export interface StreetSizeInput {
  phone: boolean;
  /** The size he left it at on this device; a phone rests small. */
  saved: "small" | "half";
  /** He opened it up to the whole board. */
  full: boolean;
  /** Answers wait for SEND, or a chat is open beside the question. */
  busy: boolean;
  own: OwnPick;
}

export function streetSize(input: StreetSizeInput): StreetSize {
  if (input.busy && input.own !== "round") return "small";
  if (input.full) return "full";
  return input.phone ? "small" : input.saved;
}

/** What a size he just picked holds against. Full hides the question, so it says nothing about it. */
export function ownPickOf(next: StreetSize, busy: boolean): OwnPick {
  if (busy) return "round";
  return next === "full" ? null : "question";
}

/** A pick ends with what it was made in: the round, then the last waiting chat. */
export function keepOwnPick(own: OwnPick, now: { busy: boolean; waiting: boolean }): OwnPick {
  if (now.busy) return own;
  return own !== null && now.waiting ? "question" : null;
}

/** Measured on the screen while the street was `street` high. */
export interface AskRoom {
  street: number;
  /** What shows of the question's part, which scrolls. */
  view: number;
  /** From the top of that part to the end of the first card to answer, its keys included. */
  needed: number;
}

/** How long a question's first layouts take. */
const ASK_SETTLES_MS = 500;

/**
 * A question's room is taken during its first layouts, so later ones do not move what he reads. A
 * measure that finds the ask still cut off counts at any time: a window squeezed to nothing cannot
 * say how much is missing, so the first measure may give too little.
 */
export function countsAsAskRoom(ask: AskRoom, sinceFirstMs: number): boolean {
  return sinceFirstMs <= ASK_SETTLES_MS || ask.view < ask.needed;
}

/** Half the room, less what the first question to answer needs to show its keys. */
export function streetHeightOver(ask: AskRoom, room: StreetRoom): number {
  const free = Math.floor(ask.view - ask.needed - ASK_GAP);
  return Math.max(STREET_SMALL_HEIGHT, Math.min(streetHeight("half", room), ask.street + free));
}

/** A low window, or a phone on its side, keeps the plain board. A phone upright scrolls instead. */
export function hasStreetRoom(height: number): boolean {
  return height >= LEAST_ROOM;
}

/** Heights of the street itself in a room that also holds its bar. */
export function streetHeight(size: StreetSize, room: StreetRoom): number {
  const full = Math.max(STREET_SMALL_HEIGHT, room.height - STREET_BAR_HEIGHT);
  if (size === "full") return full;
  if (size === "small") return STREET_SMALL_HEIGHT;
  const share = room.tall ? HALF_SHARE.tall : HALF_SHARE.wide;
  const half = Math.round(room.height * share) - STREET_BAR_HEIGHT;
  return Math.min(full, Math.max(STREET_SMALL_HEIGHT, half));
}

/** The size his drag was let go nearest to. */
export function snapStreetSize(height: number, room: StreetRoom): StreetSize {
  const sizes: StreetSize[] = ["small", "half", "full"];
  const away = (size: StreetSize) => Math.abs(streetHeight(size, room) - height);
  return sizes.reduce((best, size) => (away(size) < away(best) ? size : best));
}

/** Where the size key goes next: a phone has the strip and the whole screen only. */
export function nextStreetSize(size: StreetSize, phone: boolean): StreetSize {
  if (phone) return size === "full" ? "small" : "full";
  if (size === "small") return "half";
  return size === "half" ? "full" : "small";
}
