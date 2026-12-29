/** A message the pill counts, as much of it as says why it left. */
export interface SeenMessage {
  id: string;
  /** The host has begun to hand it to the agent. */
  isDispatching: boolean;
  /** A command of his, or the send that put it there, is on its way to the host. */
  isBusy: boolean;
}

export interface SeenQueue {
  messages: readonly SeenMessage[];
  /** The rows are what the host holds now, not what this chat last saw of it. */
  isLive: boolean;
}

export interface QueueChange {
  /** The agent took a message. */
  isTaken: boolean;
  /** Messages that left, and nothing says yet whether the agent has them. */
  unsure: readonly string[];
}

/**
 * Why messages left the queue between two looks at it. Only a message that stands in the chat went
 * to the agent. The queue can lose it a moment before the chat shows it, so what he did not take
 * back himself may still turn out to be taken.
 */
export function readQueueChange(
  before: SeenQueue,
  now: SeenQueue,
  busy: ReadonlySet<string>,
  delivered: ReadonlySet<string> | undefined,
): QueueChange {
  if (!before.isLive || !now.isLive) return { isTaken: false, unsure: [] };
  const waiting = new Set(now.messages.map(({ id }) => id));
  const gone = before.messages.filter(({ id }) => !waiting.has(id));
  const isTakenBack = ({ id, isBusy, isDispatching }: SeenMessage) =>
    !isDispatching && (isBusy || busy.has(id));
  return {
    isTaken: gone.some(({ id }) => delivered?.has(id)),
    unsure: gone
      .filter((message) => !delivered?.has(message.id) && !isTakenBack(message))
      .map(({ id }) => id),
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
  unsure: readonly string[];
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
      change: QueueChange;
    }
  | { type: "landed" }
  /** The chat shows a message that had left the queue. */
  | { type: "found taken"; isLast: boolean }
  /** No one says where the messages went. */
  | { type: "gave up" }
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
  unsure: [],
});

function change(state: PillState, event: PillEvent & { type: "changed" }): PillState {
  const { waiting, queuedHere, change: left } = event;
  const isLost = state.flying !== null && !waiting.includes(state.flying);
  const next = isLost ? { ...state, flying: null } : state;
  if (queuedHere !== null) {
    // Two are never in the air: the first is at its place when the second leaves.
    const cleared = next.flying === null ? next : land(next);
    const queued = { ...cleared, queuedHere: next.queuedHere + 1, unsure: [] };
    if (!event.flies) return land(queued);
    return { ...queued, flying: queuedHere, isSent: queued.isSent && waiting.length === 1 };
  }
  if (left.isTaken) return take(next, waiting.length === 0);
  if (left.unsure.length > 0) return { ...next, unsure: left.unsure };
  return next;
}

export function nextPillState(state: PillState, event: PillEvent): PillState {
  switch (event.type) {
    case "changed":
      return change(state, event);
    case "landed":
      return land(state);
    case "found taken":
      return take(state, event.isLast);
    case "gave up":
      return { ...state, unsure: [] };
    case "sent was read":
      return { ...state, isSent: false };
  }
}
