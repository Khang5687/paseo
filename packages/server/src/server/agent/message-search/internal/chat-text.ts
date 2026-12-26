import type { IndexedMessage, IndexedScope, MessageSearchStore } from "./store.js";

/** How long the text stays after the last search: longer than a pause between two words. */
const HOLD_MS = 60_000;

/** One message in memory. A message that changes is replaced, so nothing known of it is stale. */
export interface HeldMessage extends IndexedMessage {
  /** Where the text joins two blocks of a reply; absent until a match crosses a line break. */
  blockBreaks?: readonly number[];
}

/** One chat in memory, oldest message first, at the state `scope` names. */
export interface HeldChat {
  scope: IndexedScope;
  readonly messages: Map<number, HeldMessage>;
}

/**
 * The indexed text of the chat Find searched last, kept in memory while its reader types. Reading
 * a long chat from the index costs many times more than searching it, and every letter searches.
 */
export class ChatText {
  private held: HeldChat | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly store: MessageSearchStore) {}

  /**
   * Every message of a chat. `scope` is its current, complete index state. A search that let the
   * event loop run passes the chat it had: another chat may be the one held by now.
   */
  read(scope: IndexedScope, had: HeldChat | null = this.held): HeldChat {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.release(), HOLD_MS);
    this.timer.unref();

    const known =
      had?.scope.agentId === scope.agentId &&
      had.scope.epoch === scope.epoch &&
      had.scope.retirementCount === scope.retirementCount
        ? had
        : null;
    const chat = known ?? { scope, messages: new Map<number, HeldMessage>() };
    if (known?.scope.syncedSeq === scope.syncedSeq) {
      this.held = chat;
      return chat;
    }

    const changed = this.store.localMessages(scope.agentId, {
      sinceSeq: known?.scope.syncedSeq ?? 0,
      afterSeqStart: -1,
      limit: Number.MAX_SAFE_INTEGER,
    });
    // A message that grew keeps its place in the map, and a new one starts after all others.
    for (const message of changed) chat.messages.set(message.seqStart, message);
    chat.scope = scope;
    this.held = chat;
    return chat;
  }

  release(): void {
    clearTimeout(this.timer);
    this.held = null;
  }
}
