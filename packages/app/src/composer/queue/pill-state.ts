/** A message the pill counts, as much of it as says why it left. */
export interface SeenMessage {
  id: string;
  /** The host has begun to hand it to the agent. */
  isDispatching: boolean;
  /** He is taking it out of the queue. */
  isTakenBack: boolean;
}

/** A message that left, and nothing says yet whether the agent has it. */
export interface GoneMessage {
  id: string;
  /** He took it back, or its send failed: the pill lets go of it at once. */
  isTakenBack: boolean;
}

/** Gone, and looked for in the chat until this time. */
interface SoughtMessage extends GoneMessage {
  until: number;
}

/** The chat shows a message the agent took within this time of its leaving the queue. */
export const UNSURE_MS = 400;

export interface SeenQueue {
  messages: readonly SeenMessage[];
  /** The rows are what the host holds now, not what this chat last saw of it. */
  isLive: boolean;
}

export interface QueueChange {
  /** The agent took a message. */
  isTaken: boolean;
  unsure: readonly GoneMessage[];
}

/**
 * Why messages left the queue between two looks at it. Only a message that stands in the chat went
 * to the agent. The queue can lose it a moment before the chat shows it, so each may still turn out
 * to be taken, also one that he took back too late.
 */
export function readQueueChange(
  before: SeenQueue,
  now: SeenQueue,
  isTakenBackNow: (id: string) => boolean,
  delivered: ReadonlySet<string> | undefined,
): QueueChange {
  if (!before.isLive || !now.isLive) return { isTaken: false, unsure: [] };
  const waiting = new Set(now.messages.map(({ id }) => id));
  const gone = before.messages.filter(({ id }) => !waiting.has(id));
  return {
    isTaken: gone.some(({ id }) => delivered?.has(id)),
    unsure: gone
      .filter(({ id }) => !delivered?.has(id))
      .map(({ id, isDispatching, isTakenBack }) => ({
        id,
        isTakenBack: !isDispatching && (isTakenBack || isTakenBackNow(id)),
      })),
  };
}

/** What the pill shows beside its count. */
export interface PillState {
  /** The message on its way from Send. It counts when it lands. */
  flying: string | null;
  /** One more for each thing worth a look; the pill takes the accent colour for it. */
  lit: number;
  /** One more for each message of his that landed. */
  landed: number;
  /** One more for each message he queued here. */
  queuedHere: number;
  /** The agent took the last one. */
  isSent: boolean;
  /** Messages that left a moment ago, and perhaps to the agent. */
  unsure: readonly SoughtMessage[];
}

export const RESTING_PILL: PillState = {
  flying: null,
  lit: 0,
  landed: 0,
  queuedHere: 0,
  isSent: false,
  unsure: [],
};

export type PillEvent =
  | {
      type: "changed";
      /** Everything that waits now. */
      waiting: readonly string[];
      /** What he has just queued in this chat's box. */
      queuedHere: string | null;
      /** Whether it can be shown on its way; with less motion it is there at once. */
      flies: boolean;
      at: number;
      change: QueueChange;
    }
  | { type: "landed" }
  /** The chat shows messages that had left the queue. */
  | { type: "found taken"; ids: readonly string[]; isLast: boolean }
  /** No one says where the messages went that were looked for until then. */
  | { type: "gave up"; at: number }
  | { type: "sent was read" };

const land = (state: PillState): PillState => ({
  ...state,
  flying: null,
  lit: state.lit + 1,
  landed: state.landed + 1,
  isSent: false,
});

const take = (state: PillState, isLast: boolean): PillState => ({
  ...state,
  lit: state.lit + 1,
  isSent: isLast,
});

function change(state: PillState, event: PillEvent & { type: "changed" }): PillState {
  const { waiting, queuedHere, change: left } = event;
  const isLost = state.flying !== null && !waiting.includes(state.flying);
  const next: PillState = {
    ...state,
    flying: isLost ? null : state.flying,
    unsure: [
      ...state.unsure.filter(({ id }) => !waiting.includes(id)),
      ...left.unsure.map((message) => ({ ...message, until: event.at + UNSURE_MS })),
    ],
  };
  if (queuedHere !== null) {
    // Two are never in the air: the first is at its place when the second leaves.
    const cleared = next.flying === null ? next : land(next);
    const queued = { ...cleared, queuedHere: next.queuedHere + 1 };
    if (!event.flies) return land(queued);
    return { ...queued, flying: queuedHere, isSent: queued.isSent && waiting.length === 1 };
  }
  return left.isTaken ? take(next, waiting.length === 0) : next;
}

export function nextPillState(state: PillState, event: PillEvent): PillState {
  switch (event.type) {
    case "changed":
      return change(state, event);
    case "landed":
      return land(state);
    case "found taken":
      return {
        ...take(state, event.isLast),
        unsure: state.unsure.filter(({ id }) => !event.ids.includes(id)),
      };
    case "gave up":
      return { ...state, unsure: state.unsure.filter(({ until }) => until > event.at) };
    case "sent was read":
      return { ...state, isSent: false };
  }
}
