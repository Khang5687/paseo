// The control board's alert (docs/control-board.md): a chat that starts to wait washes the board
// in the asking colour and chimes once; after the settle time the wash turns into a breathing
// edge; a touch, or nothing left waiting, ends it. Everything here is pure so the rules are tested.

export interface SeenWait {
  /** When the chat started waiting, as last seen. */
  since: number | null;
  /** The asks it waited on then. */
  asks: ReadonlySet<string>;
}

/** What the board last knew of each chat that waited. */
export type SeenWaits = ReadonlyMap<string, SeenWait>;

export interface WaitingChatStamp {
  key: string;
  /** When the chat started waiting, on the host's clock; null when the host did not say. */
  waitingSince: number | null;
  /** One key per thing it waits on (question, permission, command). Empty: a reply to read. */
  asks: readonly string[];
}

/**
 * The chats that started to wait on something new since the board last looked. A chat counts
 * when it begins a wait the board has not seen: a key it never saw that began waiting after the
 * board opened, or a key it saw whose wait began again later and asks something it did not ask
 * before (a chat with only a reply to read always asks something new). These never count: a chat
 * answered elsewhere, which only leaves; a re-render, with the same stamps; a reconnect, or a host
 * that connects late, which bring back waits that began before; a chat that ran after one answer
 * and waits again on the questions it still had open; a chat with no start time.
 */
export function detectNewAsks(
  seen: SeenWaits,
  chats: readonly WaitingChatStamp[],
  openedAt: number,
): { seen: Map<string, SeenWait>; arrived: string[] } {
  const next = new Map(seen);
  const arrived: string[] = [];
  for (const { key, waitingSince, asks } of chats) {
    const before = seen.get(key);
    const unchanged =
      before?.since === waitingSince &&
      before.asks.size === asks.length &&
      asks.every((ask) => before.asks.has(ask));
    if (!unchanged) next.set(key, { since: waitingSince, asks: new Set(asks) });
    if (waitingSince === null) continue;
    if (!before) {
      if (waitingSince >= openedAt) arrived.push(key);
      continue;
    }
    if (before.since === null || waitingSince <= before.since) continue;
    if (asks.length === 0 || asks.some((ask) => !before.asks.has(ask))) arrived.push(key);
  }
  return { seen: next, arrived };
}

export type BoardAlert =
  | { phase: "none" }
  /** The board is washed in the asking colour since `since`. */
  | { phase: "wash"; since: number }
  /** The wash settled: dark again, with an edge in the asking colour. */
  | { phase: "edge" };

export const NO_ALERT: BoardAlert = { phase: "none" };

export function alertOnArrival(now: number): BoardAlert {
  return { phase: "wash", since: now };
}

/** The wash settles into the edge once it has run `settleMs` with no touch. */
export function alertAt(alert: BoardAlert, now: number, settleMs: number): BoardAlert {
  if (alert.phase === "wash" && now - alert.since >= settleMs) return { phase: "edge" };
  return alert;
}

/** When a washing board settles, or null when nothing is due. */
export function alertSettlesAt(alert: BoardAlert, settleMs: number): number | null {
  return alert.phase === "wash" ? alert.since + settleMs : null;
}

/** A touch anywhere on the board, or an answer, ends the alert at once. */
export function alertOnTouch(): BoardAlert {
  return NO_ALERT;
}

/** Nothing left waiting: nothing to alert about. */
export function alertOnWaitingCount(alert: BoardAlert, waiting: number): BoardAlert {
  return waiting === 0 ? NO_ALERT : alert;
}

/** The Need you lamp flashes from the arrival until the touch. */
export function isAlertFlashing(alert: BoardAlert): boolean {
  return alert.phase !== "none";
}
