import type { IndexedMessage, IndexedScope, MessageSearchStore } from "./store.js";

/** How long the text stays after the last search: longer than a pause between two words. */
const HOLD_MS = 60_000;

/**
 * The indexed text of the chat Find searched last, kept in memory while its reader types. Reading
 * a long chat from the index costs many times more than searching it, and every letter searches.
 */
export class ChatText {
  private held: { scope: IndexedScope; messages: Map<number, IndexedMessage> } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly store: MessageSearchStore) {}

  /** Every message of a chat, oldest first. `scope` is its current, complete index state. */
  read(scope: IndexedScope): Iterable<IndexedMessage> {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.release(), HOLD_MS);
    this.timer.unref();

    const known =
      this.held?.scope.agentId === scope.agentId &&
      this.held.scope.epoch === scope.epoch &&
      this.held.scope.retirementCount === scope.retirementCount
        ? this.held
        : null;
    if (known?.scope.syncedSeq === scope.syncedSeq) return known.messages.values();

    const messages = known?.messages ?? new Map<number, IndexedMessage>();
    const changed = this.store.localMessages(scope.agentId, {
      sinceSeq: known?.scope.syncedSeq ?? 0,
      afterSeqStart: -1,
      limit: Number.MAX_SAFE_INTEGER,
    });
    // A message that grew keeps its place in the map, and a new one starts after all others.
    for (const message of changed) messages.set(message.seqStart, message);
    this.held = { scope, messages };
    return messages.values();
  }

  release(): void {
    clearTimeout(this.timer);
    this.held = null;
  }
}
