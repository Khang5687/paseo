import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessageItem, StreamItem } from "@/types/stream";
import { createLiveHead, LIVE_HEAD_REFRESH_MS } from "./live-head";

function reply(text: string, id = "a1"): AssistantMessageItem {
  return {
    kind: "assistant_message",
    id,
    messageId: id,
    turnId: "turn-1",
    text,
    timestamp: new Date(text.length),
  };
}

const notice: StreamItem = {
  kind: "notification",
  sourceType: "notification",
  id: "n1",
  level: "info",
  message: "Working",
  timestamp: new Date(0),
};

function chat(rows: StreamItem[] | undefined, textApart = true) {
  let current = rows;
  const listeners = new Set<() => void>();
  const liveHead = createLiveHead({
    textApart,
    read: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const renders: string[][] = [];
  const texts: (string | null)[] = [];
  const stopRows = liveHead.subscribeRows(() =>
    renders.push((liveHead.getRows() ?? []).map((row) => ("text" in row ? row.text : row.id))),
  );
  const stopText = liveHead.subscribe(() => texts.push(liveHead.read("a1")));
  return {
    liveHead,
    renders,
    texts,
    write(next: StreamItem[] | undefined) {
      current = next;
      for (const listener of listeners) listener();
    },
    stop() {
      stopRows();
      stopText();
      return listeners.size;
    },
  };
}

describe("the live rows of a chat", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tells the reply's row about more text, and the rows once a second", () => {
    const { liveHead, renders, texts, write } = chat([notice, reply("One")]);
    write([notice, reply("One two")]);
    write([notice, reply("One two three")]);

    expect(texts).toEqual(["One two", "One two three"]);
    expect(renders).toEqual([]);
    expect(liveHead.getRows()).toEqual([notice, reply("One")]);

    vi.advanceTimersByTime(LIVE_HEAD_REFRESH_MS);
    expect(renders).toEqual([["n1", "One two three"]]);
  });

  it.each([
    ["a new row", [reply("One two"), notice]],
    ["another reply", [reply("One two", "a2")]],
    ["a text that was written anew", [reply("Two")]],
    ["the end of the reply", undefined],
  ])("brings the rows at once with %s", (_, next) => {
    const { liveHead, renders, write } = chat([reply("One")]);
    write([reply("One t")]);
    write(next);

    expect(liveHead.getRows()).toBe(next);
    expect(renders).toHaveLength(1);
    vi.advanceTimersByTime(LIVE_HEAD_REFRESH_MS);
    expect(renders).toHaveLength(1);
  });

  it("brings every arrival with the rows when more than the reply's row draws from its text", () => {
    const { liveHead, renders, write } = chat([reply("One")], false);
    write([reply("One two")]);

    expect(renders).toEqual([["One two"]]);
    expect(liveHead.read("a1")).toBeNull();
  });

  it("does not follow the text of a chat that does not show", () => {
    const { liveHead, texts, write } = chat([reply("One")]);
    liveHead.setShown(false);
    write([reply("One two")]);

    expect(texts).toEqual([]);
    expect(liveHead.read("a1")).toBeNull();
  });

  it("tells the text of a chat that shows again what came meanwhile", () => {
    const { liveHead, texts, write } = chat([reply("One")]);
    liveHead.setShown(false);
    write([reply("One two")]);
    liveHead.setShown(true);

    expect(texts).toEqual(["One two"]);
  });

  it("catches up with text that came before the first reader, or while there was none", () => {
    let current = [reply("One")];
    const liveHead = createLiveHead({
      textApart: true,
      read: () => current,
      subscribe: () => () => {},
    });
    const readFor = (ms: number) => {
      const renders: string[] = [];
      const stop = liveHead.subscribeRows(() => {
        const [row] = liveHead.getRows() as AssistantMessageItem[];
        renders.push(row.text);
      });
      vi.advanceTimersByTime(ms);
      stop();
      return renders;
    };

    current = [reply("One two")];
    expect(readFor(LIVE_HEAD_REFRESH_MS / 2)).toEqual([]);
    expect(readFor(LIVE_HEAD_REFRESH_MS)).toEqual(["One two"]);
    current = [reply("One two three")];
    expect(readFor(LIVE_HEAD_REFRESH_MS)).toEqual(["One two three"]);
  });

  it("lets go of the store with its last reader", () => {
    const { renders, write, stop } = chat([reply("One")]);
    write([reply("One two")]);

    expect(stop()).toBe(0);
    vi.advanceTimersByTime(LIVE_HEAD_REFRESH_MS);
    expect(renders).toEqual([]);
  });
});
