import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RevealedHistory } from "./use-stream-history-window";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

const VIEWPORT_HEIGHT = 400;
let rowHeight = 150;
/** Long enough that the background draw takes more than a frame. */
const ROW_COST_MS = 1;

function row(index: number, name = "message"): StreamItem {
  return {
    kind: "user_message",
    id: `${name}-${index}`,
    text: `message ${index}`,
    timestamp: new Date(0),
  };
}
function Row({ id }: { id: string }) {
  const until = performance.now() + ROW_COST_MS;
  while (performance.now() < until);
  const style = React.useMemo(() => ({ height: rowHeight }), []);
  return (
    <div data-drawn="true" style={style}>
      {id}
    </div>
  );
}
const renderRow = (item: StreamItem) => <Row id={item.id} />;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  rowHeight = 150;
  // The background render has to stay in the background, so nothing here runs in act().
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:500px;height:${VIEWPORT_HEIGHT}px`;
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  root.unmount();
  host.remove();
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
});

const viewportRef = React.createRef<StreamViewportHandle>();
const strategy = createWebStreamStrategy({ isMobileBreakpoint: true });
// Stable as in the app: with new ones in each render the list goes to its end.
const handlers = {
  onNearBottomChange: () => {},
  onNearHistoryStart: async () => true,
};
function render(historyMounted: StreamItem[], revealedHistory: RevealedHistory | null) {
  const input: StreamRenderInput = {
    agentId: "agent",
    segments: { historyVirtualized: [], historyMounted, liveHead: [] },
    boundary: { hasVirtualizedHistory: false, hasMountedHistory: true, hasLiveHead: false },
    revealedHistory,
    renderers: {
      renderHistoryVirtualizedRow: renderRow,
      renderHistoryMountedRow: renderRow,
      renderLiveHeadRow: renderRow,
      renderLiveAuxiliary: () => null,
    },
    listEmptyComponent: null,
    viewportRef,
    routeBottomAnchorRequest: null,
    isAuthoritativeHistoryReady: true,
    ...handlers,
    isLoadingOlderHistory: false,
    hasOlderHistory: false,
    olderHistoryProgressKey: null,
    scrollEnabled: true,
    listStyle: null,
    baseListContentContainerStyle: null,
    forwardListContentContainerStyle: null,
    contentMaxWidth: 500,
  };
  root.render(strategy.render(input));
}

const drawnRows = () =>
  [...host.querySelectorAll('[data-drawn="true"]')].map((node) =>
    Number(node.textContent?.slice(8)),
  );
const rowTop = (id: string) =>
  host.querySelector(`[data-history-row-id="${id}"]`)!.getBoundingClientRect().top -
  host.getBoundingClientRect().top;
const history = Array.from({ length: 60 }, (_, index) => row(index));

async function frames(count: number) {
  for (let frame = 0; frame < count; frame += 1) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}
/** What the rows were at the first commit that has `id`. */
function firstCommitWith(id: string): Promise<number[]> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (!host.querySelector(`[data-history-row-id="${id}"]`)) return;
      observer.disconnect();
      resolve(drawnRows());
    });
    observer.observe(host, { childList: true, subtree: true });
  });
}

it("draws the screen a jump lands on first and the rows below it after, without moving the match", async () => {
  render(history.slice(40), null);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(20));

  const first = firstCommitWith("message-2");
  render(history, { messageId: "message-2", endId: "message-40" });
  const drawn = await first;
  expect(drawn).toEqual(expect.arrayContaining([0, 1, 2, 3, 4, 5, 40, 59]));
  expect(drawn.length).toBeLessThan(30);

  viewportRef.current!.scrollToMessage!("message-2");
  const landed = rowTop("message-2");
  expect(landed).toBeGreaterThanOrEqual(0);
  expect(landed).toBeLessThan(VIEWPORT_HEIGHT);

  await vi.waitFor(() => expect(drawnRows()).toHaveLength(60));
  await frames(3);
  expect(rowTop("message-2")).toBeCloseTo(landed, 0);
});

it("draws the rows a quick reader scrolls to before they are painted, the rest later", async () => {
  render(history.slice(40), null);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(20));
  const first = firstCommitWith("message-2");
  render(history, { messageId: "message-2", endId: "message-40" });
  expect(await first).not.toContain(20);
  // Find counts in a message only once it is no longer busy.
  expect(
    host.querySelector('[data-history-row-id="message-20"] [aria-busy="true"]'),
  ).not.toBeNull();

  const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]')!;
  scroller.scrollTop += rowTop("message-20");
  scroller.dispatchEvent(new Event("scroll"));
  const drawn = drawnRows();
  expect(drawn).toEqual(expect.arrayContaining([20, 21, 22]));
  expect(drawn.length).toBeLessThan(40);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(60));
});

/** Points of the screen that late rows hold empty, for each frame as it is painted. */
function filmHoles(): () => number[] {
  const holes: number[] = [];
  const screen = host.getBoundingClientRect();
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    const busy = [...host.querySelectorAll('[aria-busy="true"]')];
    holes.push(
      busy.reduce((sum, node) => {
        const box = node.getBoundingClientRect();
        return (
          sum + Math.max(0, Math.min(box.bottom, screen.bottom) - Math.max(box.top, screen.top))
        );
      }, 0),
    );
  });
  port1.start();
  let frame = 0;
  const tick = () => {
    // A message sent in the frame arrives after its paint.
    port2.postMessage(null);
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
    port1.close();
    return holes;
  };
}
const long = Array.from({ length: 200 }, (_, index) => row(index));
const jump: RevealedHistory = { messageId: "message-2", endId: "message-180" };
/** As find does: the rows are asked for before a frame, and scrolled to in it. */
async function jumpFarUp() {
  render(long.slice(180), null);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(20));
  await frames(3);
  render(long, jump);
  while (!host.querySelector('[data-history-row-id="message-2"]')) await frames(1);
  viewportRef.current!.scrollToMessage!("message-2");
}

it.each([150, 60, 20])("lands on a full screen when the rows are %i high", async (height) => {
  rowHeight = height;
  const stop = filmHoles();
  await jumpFarUp();
  await frames(10);
  const holes = stop();
  expect(holes.length).toBeGreaterThan(5);
  expect(holes.filter((hole) => hole > 0)).toEqual([]);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(200));
});

it("keeps the screen full when the match is further down than the message's top", async () => {
  const stop = filmHoles();
  await jumpFarUp();
  viewportRef.current!.scrollToMessage!("message-2", {
    signal: new AbortController().signal,
    targetTop: () =>
      host.querySelector('[data-history-row-id="message-12"]')!.getBoundingClientRect().top,
  });
  await frames(10);
  expect(rowTop("message-12")).toBeCloseTo(8, 0);
  expect(stop().filter((hole) => hole > 0)).toEqual([]);
});

it("goes to the end and stays there when asked right after the jump", async () => {
  rowHeight = 60;
  await jumpFarUp();
  viewportRef.current!.scrollToBottom("jump-to-bottom");
  const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]')!;
  const gaps: number[] = [];
  for (let frame = 0; frame < 40; frame += 1) {
    await frames(1);
    // Read after the paint, so the frame's own corrections count.
    await new Promise((resolve) => setTimeout(resolve));
    gaps.push(Math.round(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop));
  }
  expect(drawnRows()).toHaveLength(200);
  expect(gaps.filter((gap) => gap > 1)).toEqual([]);
});

it("draws the rows of a turn that is opened after the jump at once", async () => {
  await jumpFarUp();
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(200));
  await frames(3);
  const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]')!;
  scroller.scrollTop += rowTop("message-20") - 100;
  await frames(3);

  const first = firstCommitWith("opened-0");
  const opened = Array.from({ length: 6 }, (_, index) => row(index, "opened"));
  render([...long.slice(0, 21), ...opened, ...long.slice(21)], jump);
  expect(await first).toHaveLength(206);
  expect(rowTop("message-20")).toBeCloseTo(100, 0);
});

it("draws every row at once when history is paged in", async () => {
  render(history.slice(40), null);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(20));

  const first = firstCommitWith("message-2");
  render(history, null);
  expect(await first).toHaveLength(60);
});
