import React, { act } from "react";
import type { Root } from "react-dom/client";
import { createRegistriesRoot } from "@/core-actions/testing";
import { PortalProvider } from "@gorhom/portal";
import type { AgentMetric } from "@getpaseo/protocol/agent-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import {
  createNativePointerCapabilitiesSource,
  PointerCapabilitiesProvider,
} from "@/hooks/pointer-capabilities";
import { i18n } from "@/i18n/i18next";
import type { TurnTiming } from "@/timeline/turn-time";
import type { StreamItem } from "@/types/stream";
import { createNativeStreamStrategy } from "./strategy-native";
import { SLOW_MESSAGES_DELAY_MS } from "@/timeline/use-slow-messages";
import { CompletedTurnFooterRow, TurnFooter, type AssistantTurnForkHandler } from "./turn-footer";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// A Sunday, so a turn that ended on Friday shows a weekday timestamp.
const NOW = new Date(2026, 10, 8, 5, 0);
const FRIDAY_NIGHT = new Date(2026, 10, 6, 23, 11);

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = document.createElement("div");
  host.style.width = "880px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
});

const reply: StreamItem = {
  kind: "assistant_message",
  id: "reply",
  text: "Done.",
  timestamp: FRIDAY_NIGHT,
};

function renderCompletedFooter(timing: TurnTiming): void {
  act(() =>
    root.render(
      <CompletedTurnFooterRow
        strategy={createNativeStreamStrategy()}
        items={[reply]}
        timing={timing}
        startIndex={0}
        supportsTimelineCursor={false}
      />,
    ),
  );
}

/** How many painted lines each footer label takes. */
function paintedLinesByLabel(element: HTMLElement): Record<string, number> {
  const lines: Record<string, number> = {};
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode.textContent ?? "";
    if (!text.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    lines[text] = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
  }
  return lines;
}

// The footer shows the duration and swaps to the end timestamp on hover or tap. Neither label
// may be sized by the other: a timestamp with more characters can still paint narrower.
it.each([
  {
    language: "en",
    timing: { completedAt: FRIDAY_NIGHT, durationMs: 26_000 },
    duration: "Worked for 26s",
  },
  // CJK glyphs make the shorter string paint wider in every font.
  {
    language: "ja",
    timing: { completedAt: FRIDAY_NIGHT, durationMs: 59 * 60_000 + 58_000 },
    duration: "作業時間 59m 58s",
  },
])("keeps both timing labels on one line when the chat has room ($language)", async (input) => {
  await i18n.changeLanguage(input.language);

  renderCompletedFooter(input.timing);

  expect(paintedLinesByLabel(host)).toEqual({
    [input.duration]: 1,
    "Friday 11:11 PM": 1,
  });
});

describe("a finished turn whose messages are still on their way", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW });
  });

  function renderFooter(isAwaitingMessages: boolean): void {
    act(() =>
      root.render(
        <TurnFooter
          isRunning
          isAwaitingMessages={isAwaitingMessages}
          inFlightTurnStartedAt={FRIDAY_NIGHT}
          host={null}
          strategy={createNativeStreamStrategy()}
          supportsTimelineCursor={false}
        />,
      ),
    );
  }
  const working = () => host.querySelector('[data-testid="turn-working-indicator"]') !== null;
  const line = () => host.querySelector('[data-testid="turn-awaiting-messages"]')?.textContent;

  it("says the reply is loading once the wait is long, and stops looking busy", () => {
    renderFooter(true);
    act(() => vi.advanceTimersByTime(SLOW_MESSAGES_DELAY_MS - 1));
    expect({ working: working(), line: line() }).toEqual({ working: true, line: undefined });

    act(() => vi.advanceTimersByTime(1));
    expect({ working: working(), line: line() }).toEqual({
      working: false,
      line: "Loading the reply. Slow connection.",
    });
  });

  it("never says so while the agent works, however long that takes", () => {
    renderFooter(false);
    act(() => vi.advanceTimersByTime(SLOW_MESSAGES_DELAY_MS * 10));
    expect({ working: working(), line: line() }).toEqual({ working: true, line: undefined });
  });

  it("starts a new wait when the agent went back to work in between", () => {
    renderFooter(true);
    act(() => vi.advanceTimersByTime(SLOW_MESSAGES_DELAY_MS));
    renderFooter(false);
    expect(working()).toBe(true);
    renderFooter(true);
    expect({ working: working(), line: line() }).toEqual({ working: true, line: undefined });
  });
});

const COMPLETED_TIMING: TurnTiming = { completedAt: FRIDAY_NIGHT, durationMs: 26_000 };

describe("turn stats", () => {
  const metrics: AgentMetric[] = [
    { label: "Model", value: "opus" },
    { label: "Cost", value: "$0.42", tone: "warning" },
  ];

  function renderFooterWithMetrics(turnMetrics?: AgentMetric[]): void {
    act(() =>
      root.render(
        <PortalProvider>
          <CompletedTurnFooterRow
            strategy={createNativeStreamStrategy()}
            items={[reply]}
            timing={COMPLETED_TIMING}
            startIndex={0}
            supportsTimelineCursor={false}
            turnMetrics={turnMetrics}
          />
          <FloatingPanelPortalHost />
        </PortalProvider>,
      ),
    );
  }

  it("has no trigger when the provider reported nothing for the turn", () => {
    renderFooterWithMetrics(undefined);

    expect(page.getByRole("button", { name: "Turn stats" }).elements()).toHaveLength(0);
  });

  it("shows the turn's metrics while the pointer is on the trigger", async () => {
    renderFooterWithMetrics(metrics);

    await page.getByRole("button", { name: "Turn stats" }).hover();

    const card = page.getByRole("dialog", { name: "Turn stats" });
    await expect.element(card).toBeVisible();
    await expect.element(card.getByText("Model")).toBeVisible();
    await expect.element(card.getByText("opus")).toBeVisible();
    await expect.element(card.getByText("$0.42")).toBeVisible();
  });

  it("keeps the footer's height when the trigger appears", () => {
    renderFooterWithMetrics(undefined);
    const without = host.getBoundingClientRect().height;

    renderFooterWithMetrics(metrics);

    expect(host.getBoundingClientRect().height).toBe(without);
  });
});

it("lets a finger hit Copy outside its icon on a touch screen", () => {
  host.style.padding = "40px";
  act(() =>
    root.render(
      <PointerCapabilitiesProvider value={createNativePointerCapabilitiesSource()}>
        <CompletedTurnFooterRow
          strategy={createNativeStreamStrategy()}
          items={[reply]}
          timing={COMPLETED_TIMING}
          startIndex={0}
          supportsTimelineCursor={false}
        />
      </PointerCapabilitiesProvider>,
    ),
  );
  const copy = page.getByRole("button", { name: "Copy turn" }).element();
  const box = copy.getBoundingClientRect();
  const hit = (x: number, y: number) => copy.contains(document.elementFromPoint(x, y));

  expect(hit(box.left - 7, box.top - 8)).toBe(true);
  expect(hit(box.right + 7, box.bottom + 12)).toBe(true);
  expect(hit(box.right + 9, box.bottom + 14)).toBe(false);
});

const projectedReply: StreamItem = {
  kind: "plugin",
  id: "genui/reply/1",
  source: {
    kind: "assistant_message",
    id: "reply",
    messageId: "provider-reply-1",
    text: 'Done.\n\n```ui\nCard("Summary", [])\n```',
    timelineCursor: { epoch: "e1", seq: 5, anchorSeq: 5 },
    timestamp: FRIDAY_NIGHT,
  },
  timelineCursor: { epoch: "e1", seq: 5, anchorSeq: 5 },
  timestamp: FRIDAY_NIGHT,
  pluginId: "genui",
  pluginItemId: "reply/1",
  itemKind: "genui-block",
  version: 1,
  data: {},
};

it("renders copy, fork, and duration for a plugin-projected assistant reply", () => {
  const onFork = vi.fn();

  act(() =>
    root.render(
      <CompletedTurnFooterRow
        strategy={createNativeStreamStrategy()}
        items={[projectedReply]}
        timing={COMPLETED_TIMING}
        startIndex={0}
        supportsTimelineCursor={true}
        onForkAssistantTurn={onFork}
      />,
    ),
  );

  expect(page.getByRole("button", { name: "Copy turn" }).elements()).toHaveLength(1);
  expect(page.getByRole("button", { name: "Fork chat from here" }).elements()).toHaveLength(1);
  expect(host.textContent).toContain("Worked for 26s");
});

it("forks at the closing thought and offers no Copy action without a reply", async () => {
  const fork = Promise.withResolvers<Parameters<AssistantTurnForkHandler>[0]>();
  const thought: StreamItem = {
    kind: "thought",
    id: "after",
    text: "finished",
    status: "ready",
    timestamp: FRIDAY_NIGHT,
    timelineCursor: { epoch: "e", seq: 4, anchorSeq: 4 },
  };
  act(() =>
    root.render(
      <PortalProvider>
        <CompletedTurnFooterRow
          strategy={createNativeStreamStrategy()}
          items={[thought]}
          timing={COMPLETED_TIMING}
          startIndex={0}
          supportsTimelineCursor
          onForkAssistantTurn={fork.resolve}
        />
        <FloatingPanelPortalHost />
      </PortalProvider>,
    ),
  );
  expect(host.textContent).toContain("Worked for 26s");
  expect(page.getByRole("button", { name: "Copy turn" }).elements()).toHaveLength(0);
  await page.getByRole("button", { name: "Fork chat from here" }).click();
  await page.getByRole("menuitem", { name: "Fork in a new tab" }).click();
  expect(await fork.promise).toEqual({
    target: "tab",
    boundary: { boundaryCursor: { epoch: "e", seq: 4 } },
  });
});
