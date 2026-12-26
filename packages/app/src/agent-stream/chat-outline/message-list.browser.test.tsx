import React, { act, useMemo } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import type { NearBottom } from "../near-bottom";
import { MessageList } from "./message-list";
import type { OutlineMessage } from "./messages";
import { createActivePromptPublisher } from "./model";
import type { OwnMessages } from "./use-own-messages";

const PANE = { width: 360, height: 500 };
const READING = 240;
const UP_IN_THE_CHAT: NearBottom = { get: () => false, set: () => {}, subscribe: () => () => {} };
const ignore = () => {};

let root: Root;
let host: HTMLDivElement;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("React", React);
  await page.viewport(PANE.width, PANE.height);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** The chat's messages from `from` to 300. Every third one is a script's. */
function messagesFrom(from: number): OutlineMessage[] {
  return Array.from({ length: 301 - from }, (_, index) => {
    const seq = from + index;
    return { seq, number: seq, text: `Message ${seq}`, at: 0, fromScript: seq % 3 === 1 };
  });
}

/**
 * The list opened at message 240, or at the one pointed at, while only the messages from `from` on
 * are known. `onMount` runs when the list is in the page and has not heard its own size yet.
 */
async function openList({
  from = 200,
  pointedSeq = null,
  onMount,
}: {
  from?: number;
  pointedSeq?: number | null;
  onMount?: (show: (all: OutlineMessage[]) => void) => void;
} = {}) {
  const opensAt = pointedSeq ?? READING;
  const reading = createActivePromptPublisher();
  reading.publish(READING);
  const Pane = ({ all, own }: Pick<OwnMessages, "all" | "own">) => {
    const messages = useMemo<OwnMessages>(
      () => ({ all, own, status: "ready", retry: ignore }),
      [all, own],
    );
    return (
      <CoreRegistriesProvider>
        <View style={PANE}>
          <MessageList
            messages={messages}
            reading={reading}
            nearBottom={UP_IN_THE_CHAT}
            pointedSeq={pointedSeq}
            onPick={ignore}
            onSearch={ignore}
          />
        </View>
      </CoreRegistriesProvider>
    );
  };
  const list = () => host.querySelector<HTMLElement>('[data-testid="chat-outline-messages"]')!;
  const render = (all: OutlineMessage[]) => {
    const own = all.filter((message) => !message.fromScript);
    root.render(<Pane all={all} own={own} />);
  };
  const show = (all: OutlineMessage[]) => act(async () => render(all));
  const mounts = new MutationObserver(() => {
    if (list() === null) return;
    mounts.disconnect();
    // React Native's list hears of its size in a timeout after this.
    const sizes = new ResizeObserver(() => {
      sizes.disconnect();
      onMount?.((all) => flushSync(() => render(all)));
    });
    sizes.observe(list());
  });
  mounts.observe(host, { childList: true, subtree: true });
  await show(messagesFrom(from));
  const topOf = (seq: number) => {
    const row = host.querySelector(`[data-testid="chat-outline-message-${seq}"]`);
    if (!row) return null;
    return Math.round(row.getBoundingClientRect().top - list().getBoundingClientRect().top);
  };
  await expect.poll(() => topOf(opensAt)).not.toBeNull();
  const middle = list().clientHeight / 2;
  await expect.poll(() => Math.abs((topOf(opensAt) ?? 9999) - middle)).toBeLessThan(100);
  const scrollBy = async (points: number) => {
    const target = list().scrollTop + points;
    await act(async () => {
      list().scrollTop = target;
    });
    await expect.poll(() => Math.abs(list().scrollTop - target)).toBeLessThan(1);
    // The list hears of a scroll at most every 64 ms.
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
  };
  /** The first message that starts inside the list, and where. */
  const firstShown = () =>
    messagesFrom(1)
      .map(({ seq }) => ({ seq, top: topOf(seq) }))
      .find(({ top }) => top !== null && top >= 0)!;
  return { show, topOf, scrollBy, firstShown };
}

describe("MessageList", () => {
  it("keeps the reader's place when older messages join above", async () => {
    const list = await openList();
    await list.scrollBy(-613);
    const { seq, top } = list.firstShown();
    expect(seq).toBeLessThan(READING);

    await list.show(messagesFrom(1));
    await expect.poll(() => list.topOf(seq)).toBe(top);
  });

  it("keeps the reader's place when scripts join between", async () => {
    const list = await openList();
    await list.scrollBy(-613);
    // The row cut by the list's top is the one that stays.
    const cut = list.firstShown().seq - 1;
    const seq = cut % 3 === 1 ? cut - 1 : cut;
    const top = list.topOf(seq);
    expect(top).toBeLessThan(0);

    await act(async () => page.getByTestId("chat-outline-scripts").click());
    await expect.poll(() => list.topOf(seq)).toBe(top);
  });

  it("stays at the message being read until the reader moves it", async () => {
    const list = await openList();
    const top = list.topOf(READING)!;
    await list.show(messagesFrom(1));
    // It opens on a whole row, and is centered from then on.
    await expect.poll(() => Math.abs((list.topOf(READING) ?? 9999) - top)).toBeLessThan(80);
  });

  it("opens at the message being read when the older ones join while it opens", async () => {
    const list = await openList({ onMount: (show) => show(messagesFrom(1)) });
    // The list's own first scroll comes with its size, a frame or two later.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const top = list.topOf(READING);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(PANE.height);
  });

  it("stays at the message pointed at when its rows come again", async () => {
    const list = await openList({ from: 1, pointedSeq: 60 });
    await list.show(messagesFrom(1));
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    const top = list.topOf(60);
    expect(top).toBeGreaterThan(0);
    expect(top).toBeLessThan(PANE.height);
  });
});
