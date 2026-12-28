import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";

import { useSessionStreamStore } from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";

/** How long the chat may show its live rows without the last words of the reply being written. */
export const LIVE_HEAD_REFRESH_MS = 1_000;

/** The text of the replies being written, for a row that follows it without a render of the chat. */
export interface LiveReplies {
  /** The reply's text now, or null while the row has to go by the text it was rendered with. */
  read(itemId: string): string | null;
  subscribe(listener: () => void): () => void;
}

export interface LiveHead extends LiveReplies {
  /** The live rows to render. */
  getRows(): StreamItem[] | undefined;
  subscribeRows(listener: () => void): () => void;
  /** A chat that does not show freezes, so its replies are not followed either. */
  setShown(shown: boolean): void;
}

export interface LiveHeadSource {
  read(): StreamItem[] | undefined;
  subscribe(listener: () => void): () => void;
  /** Off when more than the reply's row draws from its text, as a timeline plugin can. */
  textApart: boolean;
}

/** Whether the only news in `next` is more text at the end of the reply being written. */
function onlyReplyGrew(rows: StreamItem[] | undefined, next: StreamItem[] | undefined): boolean {
  if (!rows || !next || rows.length !== next.length) return false;
  const last = rows.length - 1;
  const before = rows[last];
  const after = next[last];
  if (before?.kind !== "assistant_message" || after?.kind !== "assistant_message") return false;
  if (
    before.id !== after.id ||
    before.messageId !== after.messageId ||
    before.turnId !== after.turnId ||
    before.timelineCursor?.epoch !== after.timelineCursor?.epoch ||
    !after.text.startsWith(before.text)
  ) {
    return false;
  }
  return rows.every((row, index) => index === last || row === next[index]);
}

/**
 * The live rows of one chat, split in two: the rows, which the chat renders, and the text of the
 * reply being written, which only that reply's row follows. The host sends text about ten times a
 * second while the row reveals it in steps of its own, so a render of the chat for each arrival
 * would change nothing on the screen. The rows still catch up once a second, for whoever reads the
 * text from them, such as find in chat.
 */
export function createLiveHead(source: LiveHeadSource): LiveHead {
  let rows = source.read();
  let shown = true;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | null = null;
  const rowListeners = new Set<() => void>();
  const textListeners = new Set<() => void>();

  const cancelRefresh = () => {
    clearTimeout(refresh);
    refresh = undefined;
  };
  const canWait = (next: StreamItem[] | undefined) => source.textApart && onlyReplyGrew(rows, next);
  const takeRows = () => {
    cancelRefresh();
    const next = source.read();
    if (next === rows) return;
    rows = next;
    for (const listener of rowListeners) listener();
  };
  const onNews = () => {
    const next = source.read();
    if (next === rows) return;
    if (!canWait(next)) {
      takeRows();
      return;
    }
    refresh ??= setTimeout(takeRows, LIVE_HEAD_REFRESH_MS);
    if (!shown) return;
    for (const listener of textListeners) listener();
  };
  const listen = (listeners: Set<() => void>) => (listener: () => void) => {
    listeners.add(listener);
    if (!stop) {
      stop = source.subscribe(onNews);
      // Text can have come since the rows were read: a render lies between, or a while unread.
      onNews();
    }
    return () => {
      listeners.delete(listener);
      if (rowListeners.size > 0 || textListeners.size > 0) return;
      stop?.();
      stop = null;
      cancelRefresh();
    };
  };

  return {
    getRows() {
      const next = source.read();
      if (next !== rows && !canWait(next)) rows = next;
      return rows;
    },
    subscribeRows: listen(rowListeners),
    read(itemId) {
      if (!shown || !source.textApart) return null;
      const row = source.read()?.findLast((item) => item.id === itemId);
      return row?.kind === "assistant_message" ? row.text : null;
    },
    subscribe: listen(textListeners),
    setShown(next) {
      const isBack = next && !shown;
      shown = next;
      if (!isBack || source.read() === rows) return;
      for (const listener of textListeners) listener();
    },
  };
}

export function useLiveHead(input: {
  serverId: string;
  agentId: string;
  shown: boolean;
  textApart: boolean;
}): LiveHead {
  const { serverId, agentId, shown, textApart } = input;
  const liveHead = useMemo(
    () =>
      createLiveHead({
        read: () =>
          useSessionStreamStore.getState().sessions[serverId]?.agentStreamHead?.get(agentId),
        subscribe: useSessionStreamStore.subscribe,
        textApart,
      }),
    [serverId, agentId, textApart],
  );
  useLayoutEffect(() => liveHead.setShown(shown), [liveHead, shown]);
  return liveHead;
}

const NEVER = () => () => {};

/** `message` as it stands in the store now, for a row that shows each arrival at once. */
export function useReplyNow(
  message: string,
  itemId: string | undefined,
  replies: LiveReplies | undefined,
): string {
  const read = () => (itemId ? replies?.read(itemId) : null) ?? message;
  return useSyncExternalStore(replies?.subscribe ?? NEVER, read, read);
}

export function useLiveHeadRows(liveHead: LiveHead): StreamItem[] | undefined {
  return useSyncExternalStore(liveHead.subscribeRows, liveHead.getRows, liveHead.getRows);
}
