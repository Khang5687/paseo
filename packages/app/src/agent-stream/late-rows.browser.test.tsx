import React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RevealedHistory } from "./use-stream-history-window";
import type { StreamItem } from "@/types/stream";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { createWebStreamStrategy } from "./strategy-web";

const VIEWPORT_HEIGHT = 400;
const ROW_HEIGHT = 150;

function row(index: number): StreamItem {
  return {
    kind: "user_message",
    id: `message-${index}`,
    text: `message ${index}`,
    timestamp: new Date(0),
  };
}
const rowStyle = { height: ROW_HEIGHT };
function renderRow(item: StreamItem) {
  return (
    <div data-drawn="true" style={rowStyle}>
      {item.id}
    </div>
  );
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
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
    onNearBottomChange: () => {},
    onNearHistoryStart: async () => true,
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

it("draws every row at once when history is paged in", async () => {
  render(history.slice(40), null);
  await vi.waitFor(() => expect(drawnRows()).toHaveLength(20));

  const first = firstCommitWith("message-2");
  render(history, null);
  expect(await first).toHaveLength(60);
});
