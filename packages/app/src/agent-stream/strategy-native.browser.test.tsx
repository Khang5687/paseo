import { array, double, integer, record as recordOf, sample, shuffledSubarray } from "fast-check";
import React, { act, createRef, Profiler, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Platform, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { RetainedPanelActivity } from "@/components/retained-panel";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import {
  KeyboardTargetShiftContext,
  KeyboardTranslationContext,
  type KeyboardTranslationScope,
} from "@/keyboard/shift/internal/context";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { usePanelStore } from "@/stores/panel-store";
import { ShellLayoutProvider, solveShellLayout, type ShellIntent } from "@/shell-layout";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { DEFAULT_CONTENT_MAX_WIDTH } from "@/styles/theme";
import { createManualAfterPaintScheduler } from "@/test/after-paint";
import type { StreamItem } from "@/types/stream";
import { EndPinnedScrollView, type EndPinMode } from "./native-end-pin";
import { useIsNearBottom, useNearBottom } from "./near-bottom";
import { estimateInitialStreamItemHeight } from "./initial-row-estimate";
import type { StreamRenderInput, StreamViewportHandle } from "./strategy";
import { computeEstimatedNativeListSize, createNativeStreamStrategy } from "./strategy-native";
import { FindBarRoomProvider } from "./match-placement";
import { clearOfHeaderFade, StreamTopOverlayProvider } from "./top-overlay";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ROW_HEIGHT = 120;
const REVISIT_ROW_STYLE = { height: 200 };
const ROW_COUNT = 30;
const VIEWPORT_WIDTH = 390;
const VIEWPORT_HEIGHT = 400;
const FILL = { flex: 1 };
const ROW_STYLE = { height: ROW_HEIGHT };
const LIVE_FOOTER_STYLE = { height: 24 };

const INTENT: ShellIntent = {
  chromeEnabled: true,
  focusMode: false,
  leadingWantedDocked: false,
  leadingPreferredWidth: 280,
  trailingWantedOpen: false,
  trailingPreferredWidth: 320,
  trailingMinWidth: 240,
  centerMinWidth: 0,
  activeOverlay: "none",
  floatingHeaderEligible: false,
  hasTopLeftWindowControls: false,
  leadingUsageItemShown: false,
};

function makeRows(count: number): StreamItem[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "user_message" as const,
    id: `msg-${index}`,
    text: `Message ${index}`,
    timestamp: new Date(`2026-04-20T00:00:${String(index % 60).padStart(2, "0")}.000Z`),
  }));
}

/** A timeline whose rows are all mounted history, with the boundary flags that say so. */
function mountedHistory(rows: StreamItem[]): Pick<StreamRenderInput, "segments" | "boundary"> {
  return {
    segments: { historyVirtualized: [], historyMounted: rows, liveHead: [] },
    boundary: { hasVirtualizedHistory: false, hasMountedHistory: true, hasLiveHead: false },
  };
}

let root: Root;
let host: HTMLDivElement;
const initialPanelState = usePanelStore.getState();

beforeEach(async () => {
  usePanelStore.setState(initialPanelState, true);
  await page.viewport(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
  host = document.createElement("div");
  host.style.cssText = `display:flex;flex-direction:column;width:${VIEWPORT_WIDTH}px;height:${VIEWPORT_HEIGHT}px`;
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  host.remove();
  usePanelStore.setState(initialPanelState, true);
});

function countRenderedRows(): number {
  return host.querySelectorAll('[data-testid^="native-row-"]').length;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <ViewportProvider>
      <ShellLayoutProvider intent={INTENT} reconcileOverlayStore={false}>
        <KeyboardShiftProvider>
          <MobilePanelsProvider>
            <RetainedPanelActivity active>{children}</RetainedPanelActivity>
          </MobilePanelsProvider>
        </KeyboardShiftProvider>
      </ShellLayoutProvider>
    </ViewportProvider>
  );
}

function triggerScrollDragEvent(
  scroller: HTMLElement,
  eventName: "onScrollBeginDrag" | "onScrollEndDrag",
) {
  const fiberKey = Object.keys(scroller).find((key) => key.startsWith("__reactFiber$"));
  if (!fiberKey) throw new Error("Expected React fiber on scroller element");
  let fiber = (
    scroller as unknown as Record<
      string,
      { return?: unknown; memoizedProps?: Record<string, unknown> }
    >
  )[fiberKey];
  while (fiber) {
    const handler = fiber.memoizedProps?.[eventName];
    if (typeof handler === "function") {
      handler({
        nativeEvent: {
          contentOffset: { x: scroller.scrollLeft, y: scroller.scrollTop },
          contentSize: { width: scroller.scrollWidth, height: scroller.scrollHeight },
          layoutMeasurement: { width: scroller.clientWidth, height: scroller.clientHeight },
        },
        timeStamp: Date.now(),
      });
      return;
    }
    fiber = fiber.return as typeof fiber;
  }
  throw new Error(`Expected ${eventName} handler in ScrollView fiber tree`);
}

async function openMobileSidebar() {
  await act(async () => {
    usePanelStore.getState().showMobileAgentList();
  });
}

async function closeMobileSidebar() {
  await act(async () => {
    usePanelStore.getState().showMobileAgent();
  });
}

// Twenty short rows (800 px) fit inside the 500 dp idle draw distance (100 px viewport + 750 px
// top buffer), so scrolling them between thresholds mounts and unmounts nothing.
const SHORT_ROW_COUNT = 20;
const SHORT_ROW_STYLE = { height: 40 };
const SHORT_VIEWPORT_STYLE = { height: 100 };

function renderShortRow(item: StreamItem) {
  return <View testID={`native-row-${item.id}`} style={SHORT_ROW_STYLE} />;
}

let commits = 0;
function countCommit() {
  commits += 1;
}

async function loadNoHistory() {
  return true;
}

function nextFrame() {
  return new Promise<number>((resolve) => requestAnimationFrame(resolve));
}

// The list places itself and widens its draw distance over several frames. Counting in frames lets
// a loaded machine take as long as it needs.
async function waitForCommitsToStop() {
  let seen = -1;
  while (seen !== commits) {
    seen = commits;
    await act(async () => {
      for (let frame = 0; frame < 10; frame += 1) await nextFrame();
    });
  }
}

function effectiveOpacity(node: Element): number {
  let opacity = 1;
  for (let el: Element | null = node; el && el !== host; el = el.parentElement) {
    opacity *= Number(getComputedStyle(el).opacity);
  }
  return opacity;
}

describe("computeEstimatedNativeListSize", () => {
  it("leaves out the docked composer, and the header only when it does not float over the list", () => {
    const viewport = {
      width: 390,
      height: 844,
      safeArea: { top: 47, bottom: 34, left: 0, right: 0 },
      topBand: null,
      divisions: [],
      verticalBarEdge: "none" as const,
      verticalBar: null,
      occlusions: [],
      fontScale: 1,
    };

    // The resting dock in this web build: a 120dp input box above the 34dp safe area.
    const dockHeight = 154;
    const nonFloating = solveShellLayout(viewport, { ...INTENT, floatingHeaderEligible: false });
    expect(nonFloating.center.chrome.floatingHeader).toBe(false);
    expect(computeEstimatedNativeListSize(nonFloating.center)).toEqual({
      width: nonFloating.center.width,
      height: nonFloating.center.height - nonFloating.center.chrome.headerHeight - dockHeight,
    });

    const floating = solveShellLayout(viewport, { ...INTENT, floatingHeaderEligible: true });
    expect(floating.center.chrome.floatingHeader).toBe(true);
    expect(computeEstimatedNativeListSize(floating.center)).toEqual({
      width: floating.center.width,
      // The header lies over the list, so neither it nor the top inset shortens the list.
      height: floating.center.height - dockHeight,
    });

    expect(
      computeEstimatedNativeListSize({
        ...nonFloating.center,
        width: -10,
        height: 20,
      }),
    ).toEqual({ width: 0, height: 0 });
  });
});

describe("NativeStreamViewport", () => {
  function renderMountedHistory(options: {
    strategy: ReturnType<typeof createNativeStreamStrategy>;
    agentId: string;
    rows: StreamItem[];
    rowStyle?: { height: number };
    onInitialHistoryVisibilityChange?: (visible: boolean) => void;
    onNearBottomChange?: (nearBottom: boolean) => void;
    onRenderRow?: (item: StreamItem) => void;
  }) {
    const viewportRef = createRef<StreamViewportHandle | null>();
    const rowStyle = options.rowStyle ?? ROW_STYLE;
    return act(async () => {
      root.render(
        <Shell>
          <Profiler id="timeline" onRender={countCommit}>
            <View style={FILL}>
              {options.strategy.render({
                agentId: options.agentId,
                ...mountedHistory(options.rows),
                renderers: {
                  renderHistoryVirtualizedRow: () => null,
                  renderHistoryMountedRow: (item) => {
                    options.onRenderRow?.(item);
                    return <View testID={`native-row-${item.id}`} style={rowStyle} />;
                  },
                  renderLiveHeadRow: (item) => (
                    <View testID={`native-row-${item.id}`} style={rowStyle} />
                  ),
                  renderLiveAuxiliary: () => null,
                },
                listEmptyComponent: null,
                viewportRef,
                routeBottomAnchorRequest: null,
                isAuthoritativeHistoryReady: true,
                isInitialHistoryLoading: false,
                revealInitialHistory: true,
                onInitialHistoryVisibilityChange: options.onInitialHistoryVisibilityChange,
                onNearBottomChange: options.onNearBottomChange ?? (() => {}),
                onNearHistoryStart: loadNoHistory,
                isLoadingOlderHistory: false,
                hasOlderHistory: false,
                olderHistoryProgressKey: null,
                scrollEnabled: true,
                listStyle: FILL,
                baseListContentContainerStyle: undefined,
                forwardListContentContainerStyle: undefined,
                contentMaxWidth: undefined,
              })}
            </View>
          </Profiler>
        </Shell>,
      );
    });
  }

  it("mounts with a viewport-first drawDistance, expands after onReady, and reports visibility once", async () => {
    const strategy = createNativeStreamStrategy();
    const rows = makeRows(ROW_COUNT);
    const visibilityEvents: boolean[] = [];
    const nearBottomEvents: boolean[] = [];
    let rowsAtFirstVisibility: number | null = null;
    let nearBottomCountAtFirstVisibility: number | null = null;

    await renderMountedHistory({
      strategy,
      agentId: "agent-1",
      rows,
      onInitialHistoryVisibilityChange: (visible) => {
        visibilityEvents.push(visible);
        if (visible && rowsAtFirstVisibility === null) {
          rowsAtFirstVisibility = countRenderedRows();
          nearBottomCountAtFirstVisibility = nearBottomEvents.length;
        }
      },
      onNearBottomChange: (value) => nearBottomEvents.push(value),
    });

    // Wait for initial visibility transition, then confirm drawDistance expands to the compact idle
    // reserve (500 dp) rather than the full 2000 dp scroll reserve.
    await expect.poll(() => rowsAtFirstVisibility).not.toBeNull();
    expect(rowsAtFirstVisibility).toBeGreaterThan(0);
    expect(rowsAtFirstVisibility).toBeLessThan(10);
    // Near-bottom events must stay quiet before onReady fires.
    expect(nearBottomCountAtFirstVisibility).toBe(0);

    await expect.poll(countRenderedRows).toBeGreaterThan((rowsAtFirstVisibility ?? 0) + 1);
    await waitForCommitsToStop();
    const rowsAtIdle = countRenderedRows();
    expect(rowsAtIdle).toBeLessThan(16);
    // Check the full event sequence after expansion finishes so late duplicates fail.
    expect(visibilityEvents).toEqual([false, true]);
  });

  it("promotes reserve from idle (500) to full scroll (2000) on drag, collapses to 100 on sidebar open, and restores idle (500) on sidebar close without jump", async () => {
    const originalOS = Platform.OS;
    // Use iOS so LegendList attaches native onScrollBeginDrag/onScrollEndDrag while JS scrolls
    // the DOM scroller to the bottom (Android's nativeInitialEndPin relies on Kotlin ScrollView).
    (Platform as { OS: string }).OS = "ios";
    try {
      const strategy = createNativeStreamStrategy();
      const rows = makeRows(ROW_COUNT);
      const lastRowTestId = `native-row-msg-${ROW_COUNT - 1}`;
      // 30 rows x 120px = 3600px, viewport = 400px -> visible rows ~26..29.
      // Idle reserve (500dp -> 750px top buffer) covers rows ~20..29; scroll reserve (2000dp -> 3000px) covers rows ~1..29.
      const idleReserveRowTestId = "native-row-msg-22";
      const scrollReserveRowTestId = "native-row-msg-14";

      await renderMountedHistory({
        strategy,
        agentId: "agent-two-stage",
        rows,
      });

      const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]');
      if (!scroller) throw new Error("Expected agent chat scroll container");

      // 1. Settle at compact idle reserve (500 dp): idle-buffer row mounts, far scroll-reserve row stays unmounted.
      await expect
        .poll(() => host.querySelector(`[data-testid="${idleReserveRowTestId}"]`))
        .not.toBeNull();
      await waitForCommitsToStop();
      const rowsAtIdle = countRenderedRows();
      expect(host.querySelector(`[data-testid="${scrollReserveRowTestId}"]`)).toBeNull();
      const scrollBeforeSidebar = scroller.scrollTop;
      const lastRowRectBeforeSidebar = host
        .querySelector(`[data-testid="${lastRowTestId}"]`)
        ?.getBoundingClientRect();
      expect(lastRowRectBeforeSidebar).toBeDefined();

      // 2. Open sidebar while at idle (500 dp) -> collapses off-screen reserve back to 100 dp.
      await openMobileSidebar();
      await expect
        .poll(() => host.querySelector(`[data-testid="${idleReserveRowTestId}"]`))
        .toBeNull();
      const rowsCollapsedFromIdle = countRenderedRows();
      expect(rowsCollapsedFromIdle).toBeLessThan(rowsAtIdle);
      expect(host.querySelector(`[data-testid="${lastRowTestId}"]`)).not.toBeNull();
      expect(scroller.scrollTop).toBe(scrollBeforeSidebar);
      expect(
        host.querySelector(`[data-testid="${lastRowTestId}"]`)?.getBoundingClientRect().top,
      ).toBe(lastRowRectBeforeSidebar!.top);

      // 3. Close sidebar WITHOUT switching -> restores compact idle reserve (500 dp) with zero jump.
      await closeMobileSidebar();
      await expect
        .poll(() => host.querySelector(`[data-testid="${idleReserveRowTestId}"]`))
        .not.toBeNull();
      await waitForCommitsToStop();
      expect(host.querySelector(`[data-testid="${scrollReserveRowTestId}"]`)).toBeNull();
      const rowsRestoredIdle = countRenderedRows();
      expect(rowsRestoredIdle).toBeGreaterThan(rowsCollapsedFromIdle);
      expect(scroller.scrollTop).toBe(scrollBeforeSidebar);
      expect(
        host.querySelector(`[data-testid="${lastRowTestId}"]`)?.getBoundingClientRect().top,
      ).toBe(lastRowRectBeforeSidebar!.top);

      // 4. Begin user drag -> immediately promotes reserve to full 2000 dp.
      await act(async () => {
        triggerScrollDragEvent(scroller, "onScrollBeginDrag");
      });
      await expect.poll(countRenderedRows).toBeGreaterThan(rowsRestoredIdle + 6);
      expect(host.querySelector(`[data-testid="${scrollReserveRowTestId}"]`)).not.toBeNull();
      const rowsAtScroll = countRenderedRows();
      await act(async () => {
        triggerScrollDragEvent(scroller, "onScrollEndDrag");
      });
      await waitForCommitsToStop();
      expect(countRenderedRows()).toBe(rowsAtScroll);

      // 5. Open sidebar while at full scroll reserve (2000 dp) -> collapses back to 100 dp.
      const scrollAfterDrag = scroller.scrollTop;
      await openMobileSidebar();
      await expect
        .poll(() => host.querySelector(`[data-testid="${idleReserveRowTestId}"]`))
        .toBeNull();
      expect(host.querySelector(`[data-testid="${scrollReserveRowTestId}"]`)).toBeNull();
      expect(countRenderedRows()).toBeLessThanOrEqual(rowsCollapsedFromIdle + 1);
      expect(host.querySelector(`[data-testid="${lastRowTestId}"]`)).not.toBeNull();
      expect(scroller.scrollTop).toBe(scrollAfterDrag);

      // 6. Close sidebar without switching -> restores compact idle reserve (500 dp), not 2000 dp.
      await closeMobileSidebar();
      await expect
        .poll(() => host.querySelector(`[data-testid="${idleReserveRowTestId}"]`))
        .not.toBeNull();
      await waitForCommitsToStop();
      expect(host.querySelector(`[data-testid="${scrollReserveRowTestId}"]`)).toBeNull();
      expect(countRenderedRows()).toBeLessThan(rowsAtScroll - 6);
      expect(countRenderedRows()).toBeLessThanOrEqual(rowsRestoredIdle + 1);
      expect(scroller.scrollTop).toBe(scrollAfterDrag);
    } finally {
      (Platform as { OS: string }).OS = originalOS;
    }
  });

  it("renders fewer distinct rows on a revisit and mounts the last row by placement", async () => {
    async function visit(agentId: string) {
      const afterPaint = createManualAfterPaintScheduler();
      const renderedRowIds = new Set<string>();
      await renderMountedHistory({
        strategy: createNativeStreamStrategy({ afterPaint }),
        agentId,
        rows: makeRows(ROW_COUNT),
        rowStyle: REVISIT_ROW_STYLE,
        onRenderRow: (item) => renderedRowIds.add(item.id),
      });
      await expect.poll(() => afterPaint.scheduledCount()).toBe(1);
      expect(host.querySelector(`[data-testid="native-row-msg-${ROW_COUNT - 1}"]`)).not.toBeNull();
      act(() => root.render(null));
      return renderedRowIds.size;
    }
    await visit("warm-shell");
    const first = await visit("revisited");
    expect(await visit("revisited")).toBeLessThan(first);
  });

  async function placeListWithHeldFrame() {
    const afterPaint = createManualAfterPaintScheduler();
    const strategy = createNativeStreamStrategy({ afterPaint });
    const visibilityEvents: boolean[] = [];
    const render = (agentId: string) =>
      renderMountedHistory({
        strategy,
        agentId,
        rows: makeRows(ROW_COUNT),
        onInitialHistoryVisibilityChange: (visible) => visibilityEvents.push(visible),
      });
    await render("agent-1");
    await expect.poll(() => visibilityEvents.at(-1)).toBe(true);
    return { afterPaint, visibilityEvents, render };
  }

  it("reports the placed list at once and widens it only after that frame paints", async () => {
    const { afterPaint } = await placeListWithHeldFrame();
    const rowsAtPlacement = countRenderedRows();
    expect(afterPaint.scheduledCount()).toBe(1);
    await waitForCommitsToStop();
    expect(countRenderedRows()).toBe(rowsAtPlacement);

    act(() => afterPaint.run());

    await expect.poll(countRenderedRows).toBeGreaterThan(rowsAtPlacement + 1);
  });

  it("keeps the pending commit when the tab retargets to another agent", async () => {
    const { afterPaint, visibilityEvents, render } = await placeListWithHeldFrame();
    const rowsAtPlacement = countRenderedRows();

    visibilityEvents.length = 0;
    await render("agent-2");
    expect(visibilityEvents).toEqual([true]);
    expect(afterPaint.scheduledCount()).toBe(1);
    act(() => afterPaint.run());

    await expect.poll(countRenderedRows).toBeGreaterThan(rowsAtPlacement + 1);
  });

  it("drops the pending commit when the list unmounts before the paint", async () => {
    const { afterPaint } = await placeListWithHeldFrame();

    act(() => root.render(null));

    expect(afterPaint.scheduledCount()).toBe(0);
  });

  function renderShortHistoryViewport(options: {
    strategy: ReturnType<typeof createNativeStreamStrategy>;
    viewportRef: React.RefObject<StreamViewportHandle | null>;
    agentId: string;
    rows: StreamItem[];
    isInitialHistoryLoading?: boolean;
    revealInitialHistory: boolean;
    suppressInitialHide: boolean;
    probe?: ReactNode;
    liveAuxiliary?: ReactNode;
    bottomOverlayInset?: number;
  }) {
    return (
      <Shell>
        <View style={FILL}>
          {options.strategy.render({
            agentId: options.agentId,
            ...mountedHistory(options.rows),
            renderers: {
              renderHistoryVirtualizedRow: () => null,
              renderHistoryMountedRow: renderShortRow,
              renderLiveHeadRow: renderShortRow,
              renderLiveAuxiliary: () => options.liveAuxiliary ?? null,
            },
            bottomOverlayInset: options.bottomOverlayInset,
            listEmptyComponent: null,
            viewportRef: options.viewportRef,
            routeBottomAnchorRequest: null,
            isAuthoritativeHistoryReady: !options.isInitialHistoryLoading,
            isInitialHistoryLoading: options.isInitialHistoryLoading,
            revealInitialHistory: options.revealInitialHistory,
            suppressInitialHide: options.suppressInitialHide,
            onNearBottomChange: () => {},
            onNearHistoryStart: loadNoHistory,
            isLoadingOlderHistory: false,
            hasOlderHistory: false,
            olderHistoryProgressKey: null,
            scrollEnabled: true,
            listStyle: FILL,
            baseListContentContainerStyle: undefined,
            forwardListContentContainerStyle: undefined,
            contentMaxWidth: undefined,
          })}
        </View>
        {options.probe}
      </Shell>
    );
  }

  it.each([
    { suppressInitialHide: false, opacityAtFirstRow: 0 },
    { suppressInitialHide: true, opacityAtFirstRow: 1 },
  ])(
    "draws history at opacity $opacityAtFirstRow before the list is ready when suppressInitialHide is $suppressInitialHide",
    async ({ suppressInitialHide, opacityAtFirstRow }) => {
      const strategy = createNativeStreamStrategy();
      const viewportRef = createRef<StreamViewportHandle | null>();
      const firstRowOpacities: number[] = [];
      // Read in the mutation that adds the first row, which is before the list can report ready.
      const observer = new MutationObserver(() => {
        const row = host.querySelector('[data-testid^="native-row-"]');
        if (!row || firstRowOpacities.length > 0) return;
        firstRowOpacities.push(effectiveOpacity(row));
      });
      observer.observe(host, { childList: true, subtree: true });

      await act(async () => {
        root.render(
          renderShortHistoryViewport({
            strategy,
            viewportRef,
            agentId: "agent-1",
            rows: makeRows(ROW_COUNT),
            revealInitialHistory: true,
            suppressInitialHide,
          }),
        );
      });

      await expect.poll(() => firstRowOpacities).toEqual([opacityAtFirstRow]);
      observer.disconnect();
    },
  );

  it.each([
    { turn: "idle", footerHeight: 0, liveAuxiliary: null },
    {
      turn: "running",
      footerHeight: LIVE_FOOTER_STYLE.height,
      liveAuxiliary: <View testID="live-footer" style={LIVE_FOOTER_STYLE} />,
    },
  ])(
    "keeps the overlay clearance under the last content of an $turn chat",
    async ({ footerHeight, liveAuxiliary }) => {
      const OVERLAY_INSET = 32;
      const strategy = createNativeStreamStrategy();
      const viewportRef = createRef<StreamViewportHandle | null>();

      await act(async () => {
        root.render(
          renderShortHistoryViewport({
            strategy,
            viewportRef,
            agentId: "agent-1",
            rows: makeRows(ROW_COUNT),
            revealInitialHistory: true,
            suppressInitialHide: true,
            bottomOverlayInset: OVERLAY_INSET,
            liveAuxiliary,
          }),
        );
      });

      const gapBelow = (testID: string) => {
        const scroller = host.querySelector('[data-testid="agent-chat-scroll"]');
        const element = host.querySelector(`[data-testid="${testID}"]`);
        if (!scroller || !element) return null;
        return scroller.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom;
      };
      const lastRow = `native-row-msg-${ROW_COUNT - 1}`;
      await expect.poll(() => gapBelow(lastRow)).toBe(OVERLAY_INSET + footerHeight);
      if (footerHeight) await expect.poll(() => gapBelow("live-footer")).toBe(OVERLAY_INSET);
    },
  );

  it("draws cold-fetched history at opacity 1 in the same commit revealInitialHistory turns true", async () => {
    const strategy = createNativeStreamStrategy();
    const viewportRef = createRef<StreamViewportHandle | null>();
    const layoutOpacities: number[] = [];

    function LayoutOpacityProbe({ active }: { active: boolean }) {
      useLayoutEffect(() => {
        if (!active) return;
        const el = host.querySelector('[data-testid="agent-chat-scroll"]');
        if (el) layoutOpacities.push(effectiveOpacity(el));
      });
      return null;
    }

    await act(async () => {
      root.render(
        renderShortHistoryViewport({
          strategy,
          viewportRef,
          agentId: "agent-cold-reveal",
          rows: [],
          isInitialHistoryLoading: true,
          revealInitialHistory: false,
          suppressInitialHide: false,
          probe: <LayoutOpacityProbe active={false} />,
        }),
      );
    });

    const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]');
    expect(scroller).not.toBeNull();
    expect(effectiveOpacity(scroller!)).toBe(0);

    await act(async () => {
      root.render(
        renderShortHistoryViewport({
          strategy,
          viewportRef,
          agentId: "agent-cold-reveal",
          rows: makeRows(ROW_COUNT),
          isInitialHistoryLoading: false,
          revealInitialHistory: true,
          suppressInitialHide: true,
          probe: <LayoutOpacityProbe active />,
        }),
      );
    });

    expect(layoutOpacities.length).toBeGreaterThan(0);
    expect(layoutOpacities[0]).toBe(1);
    await expect.poll(countRenderedRows).toBeGreaterThan(0);
    const firstRow = host.querySelector('[data-testid^="native-row-"]');
    expect(firstRow).not.toBeNull();
    expect(effectiveOpacity(firstRow!)).toBe(1);
  });

  it("commits nothing while a reader scrolls between the thresholds", async () => {
    const strategy = createNativeStreamStrategy();
    const rows = makeRows(SHORT_ROW_COUNT);
    const viewportRef = createRef<StreamViewportHandle | null>();
    const renderers: StreamRenderInput["renderers"] = {
      renderHistoryVirtualizedRow: () => null,
      renderHistoryMountedRow: renderShortRow,
      renderLiveHeadRow: renderShortRow,
      renderLiveAuxiliary: () => null,
    };
    const visibility: boolean[] = [];
    commits = 0;

    // The stream with the one subscriber `onNearBottomChange` has in the app: the button.
    function Timeline() {
      const nearBottom = useNearBottom("agent");
      const isNearBottom = useIsNearBottom(nearBottom);
      return (
        <View style={SHORT_VIEWPORT_STYLE}>
          {strategy.render({
            agentId: "agent",
            ...mountedHistory(rows),
            renderers,
            listEmptyComponent: null,
            viewportRef,
            routeBottomAnchorRequest: null,
            isAuthoritativeHistoryReady: true,
            onInitialHistoryVisibilityChange: (visible) => visibility.push(visible),
            onNearBottomChange: nearBottom.set,
            onNearHistoryStart: loadNoHistory,
            isLoadingOlderHistory: false,
            hasOlderHistory: true,
            olderHistoryProgressKey: "page-1",
            scrollEnabled: true,
            listStyle: FILL,
            baseListContentContainerStyle: undefined,
            forwardListContentContainerStyle: undefined,
            contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
          })}
          {isNearBottom ? null : <View testID="scroll-to-bottom" />}
        </View>
      );
    }

    await act(async () => {
      root.render(
        <Shell>
          <Profiler id="timeline" onRender={countCommit}>
            <Timeline />
          </Profiler>
        </Shell>,
      );
    });
    const scroller = host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]');
    if (!scroller) throw new Error("Expected agent chat scroll container");
    const end = () => scroller.scrollHeight - scroller.clientHeight;
    // react-native-web hands the viewport the first event of a scroll, then another after 100ms of
    // quiet. Running that timer by hand makes every offset its own scroll on any machine.
    const scrollTo = (top: number) =>
      act(async () => {
        const dispatched = new Promise((resolve) =>
          scroller.addEventListener("scroll", resolve, { once: true }),
        );
        scroller.scrollTop = top;
        await dispatched;
        vi.advanceTimersByTime(100);
      });
    const button = () => host.querySelector('[data-testid="scroll-to-bottom"]');
    await expect.poll(countRenderedRows).toBe(SHORT_ROW_COUNT);
    await expect.poll(() => visibility.at(-1)).toBe(true);
    await expect.poll(() => end() - scroller.scrollTop).toBeLessThanOrEqual(1);
    await waitForCommitsToStop();
    expect(button()).toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    // Leaving the end flips following and shows the button.
    const commitsAtEnd = commits;
    await scrollTo(end() - 200);
    expect(button()).not.toBeNull();
    expect(commits).toBeGreaterThan(commitsAtEnd);
    await waitForCommitsToStop();

    const settledCommits = commits;
    for (const offset of [220, 260, 320, 400, 480, 420, 360, 300]) {
      await scrollTo(end() - offset);
    }
    expect(commits - settledCommits).toBe(0);

    // Returning to the end hides the button, so the viewport was reporting throughout.
    await scrollTo(end());
    expect(button()).toBeNull();
  });

  function observePinIdTransitions() {
    const transitions: Array<{ from: string | null; to: string | null }> = [];
    let sawInitialPin = false;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList") {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              (node.id === "paseo-initial-end-pin" || node.querySelector("#paseo-initial-end-pin"))
            ) {
              sawInitialPin = true;
            }
          }
          continue;
        }
        if (record.type !== "attributes" || record.attributeName !== "id") continue;
        const target = record.target as Element;
        if (record.oldValue === "paseo-initial-end-pin" || target.id === "paseo-initial-end-pin") {
          sawInitialPin = true;
        }
        if (record.oldValue === "paseo-initial-end-pin" || target.id === "paseo-end-pin") {
          transitions.push({ from: record.oldValue, to: target.getAttribute("id") });
        }
      }
    });
    observer.observe(host, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["id"],
      attributeOldValue: true,
    });
    return {
      transitions,
      sawInitialPin: () => sawInitialPin,
      disconnect: () => observer.disconnect(),
    };
  }

  it("renders paseo-initial-end-pin before placement on Android and swaps to paseo-end-pin once ready", async () => {
    const originalOS = Platform.OS;
    (Platform as { OS: string }).OS = "android";
    const strategy = createNativeStreamStrategy();
    const pinObserver = observePinIdTransitions();

    try {
      await renderMountedHistory({
        strategy,
        agentId: "agent-pin-android",
        rows: makeRows(ROW_COUNT),
      });

      await expect.poll(() => host.querySelector("#paseo-end-pin")).not.toBeNull();
      expect(pinObserver.transitions).toEqual([
        { from: "paseo-initial-end-pin", to: "paseo-end-pin" },
      ]);
      expect(host.querySelector("#paseo-initial-end-pin")).toBeNull();
    } finally {
      pinObserver.disconnect();
      (Platform as { OS: string }).OS = originalOS;
    }
  });

  it("skips paseo-initial-end-pin before placement on iOS and attaches paseo-end-pin once ready", async () => {
    const originalOS = Platform.OS;
    (Platform as { OS: string }).OS = "ios";
    const strategy = createNativeStreamStrategy();
    const pinObserver = observePinIdTransitions();

    try {
      await renderMountedHistory({
        strategy,
        agentId: "agent-pin-ios",
        rows: makeRows(ROW_COUNT),
      });

      await expect.poll(() => host.querySelector("#paseo-end-pin")).not.toBeNull();
      expect(pinObserver.sawInitialPin()).toBe(false);
    } finally {
      pinObserver.disconnect();
      (Platform as { OS: string }).OS = originalOS;
    }
  });
});

interface FiberLike {
  return: FiberLike | null;
  memoizedProps: { onScrollBeginDrag?: (event: unknown) => void } | null;
}

/** A finger on the list. A browser never sends the event, so this calls the chat's own handler. */
function startDrag(list: Element) {
  const key = Object.keys(list).find((name) => name.startsWith("__reactFiber$"));
  let fiber = (list as unknown as Record<string, FiberLike | null>)[key ?? ""] ?? null;
  // The outermost one: the scroll views inside have handlers that lead nowhere in a browser.
  let drag: ((event: unknown) => void) | undefined;
  for (; fiber; fiber = fiber.return) drag = fiber.memoizedProps?.onScrollBeginDrag ?? drag;
  if (!drag) throw new Error("The chat does not listen for drags");
  const contentOffset = { x: 0, y: list.scrollTop };
  const contentSize = { width: list.scrollWidth, height: list.scrollHeight };
  const layoutMeasurement = { width: list.clientWidth, height: list.clientHeight };
  drag({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } });
}

describe("jumps", () => {
  const HEADER = 40;
  const COUNT = 120;
  const LANDING = clearOfHeaderFade(HEADER);
  const settled = { timeout: 5000 };
  // From 40 to 900 points: nothing like the height the list guesses.
  const heightOf = (index: number) => 40 + ((index * 337) % 860);
  const rowStyles = Array.from({ length: COUNT }, (_, index) => ({ height: heightOf(index) }));
  const rest = (frames: number) =>
    act(async () => {
      for (let frame = 0; frame < frames; frame += 1) await nextFrame();
    });
  const scroller = () => host.querySelector('[data-testid="agent-chat-scroll"]')!;
  /** Rows get their height over many frames, and until then the list is not where it will stay. */
  async function waitForHeights() {
    let height = -1;
    while (height !== scroller().scrollHeight) {
      height = scroller().scrollHeight;
      await rest(60);
    }
  }

  /** A chat of uneven rows under a floating header, read a little above its end. */
  async function openChat() {
    const strategy = createNativeStreamStrategy();
    const viewportRef = createRef<StreamViewportHandle | null>();
    const read: Array<string | null> = [];
    const renderRow = (item: StreamItem) => (
      <View
        testID={`native-row-${item.id}`}
        style={rowStyles[Number(item.id.slice("msg-".length))]}
      />
    );
    await act(async () => {
      root.render(
        <Shell>
          <StreamTopOverlayProvider value={HEADER}>
            <View style={FILL}>
              {strategy.render({
                agentId: "agent",
                ...mountedHistory(makeRows(COUNT)),
                renderers: {
                  renderHistoryVirtualizedRow: () => null,
                  renderHistoryMountedRow: renderRow,
                  renderLiveHeadRow: renderRow,
                  renderLiveAuxiliary: () => null,
                },
                listEmptyComponent: null,
                viewportRef,
                routeBottomAnchorRequest: null,
                isAuthoritativeHistoryReady: true,
                revealInitialHistory: true,
                suppressInitialHide: true,
                onNearBottomChange: () => {},
                onReadingPositionChange: (id) => read.push(id),
                onNearHistoryStart: loadNoHistory,
                isLoadingOlderHistory: false,
                hasOlderHistory: false,
                olderHistoryProgressKey: null,
                scrollEnabled: true,
                listStyle: FILL,
                baseListContentContainerStyle: undefined,
                forwardListContentContainerStyle: undefined,
                contentMaxWidth: undefined,
              })}
            </View>
          </StreamTopOverlayProvider>
        </Shell>,
      );
    });
    const row = (index: number) => host.querySelector(`[data-testid="native-row-msg-${index}"]`);
    await expect.poll(() => row(COUNT - 1), settled).not.toBeNull();
    await waitForHeights();
    await act(async () => {
      scroller().scrollTop -= 900;
    });
    await waitForHeights();
    const top = (index: number) => {
      const element = row(index);
      if (!element) return null;
      return Math.round(element.getBoundingClientRect().top - host.getBoundingClientRect().top);
    };
    /** How far a message is from where a jump puts it. */
    const missedBy = (index: number) => Math.abs((top(index) ?? 9999) - LANDING);
    const onScreen = () =>
      Array.from({ length: COUNT }, (_, index) => ({ index, top: top(index) })).filter(
        ({ index, top: at }) => at !== null && at < VIEWPORT_HEIGHT && at + heightOf(index) > 0,
      );
    return { viewport: () => viewportRef.current!, read, top, missedBy, onScreen };
  }

  it.each([70, 31, 5, 100])(
    "lands message %i clear of the header's fade and reads it",
    async (index) => {
      const chat = await openChat();
      await act(async () => chat.viewport().scrollToMessage?.(`msg-${index}`));
      await rest(60);
      await expect.poll(() => chat.missedBy(index), settled).toBeLessThanOrEqual(1);
      await expect.poll(() => chat.read.at(-1), settled).toBe(`msg-${index}`);
    },
  );

  it("glides to a near message and goes to a far one at once", async () => {
    const chat = await openChat();
    /** How far the list moves in the first frame that moves it. */
    const firstStepTo = async (index: number) => {
      const start = scroller().scrollTop;
      let step = 0;
      await act(async () => {
        chat.viewport().scrollToMessage?.(`msg-${index}`);
        for (let frame = 0; frame < 60; frame += 1) {
          await nextFrame();
          step ||= Math.abs(scroller().scrollTop - start);
        }
      });
      await expect.poll(() => chat.missedBy(index), settled).toBeLessThanOrEqual(1);
      return step;
    };
    const near = chat.onScreen()[0].index - 1;
    const nearStep = await firstStepTo(near);
    expect(nearStep).toBeGreaterThan(0);
    expect(nearStep).toBeLessThan(VIEWPORT_HEIGHT / 4);
    expect(await firstStepTo(20)).toBeGreaterThan(VIEWPORT_HEIGHT);
  });

  it("goes back to the exact line after a far jump", async () => {
    const chat = await openChat();
    const before = chat.onScreen();
    const goBack = chat.viewport().rememberPlace?.();
    await act(async () => chat.viewport().scrollToMessage?.("msg-9"));
    await rest(60);
    expect(chat.top(9)).not.toBeNull();
    await act(async () => expect(goBack?.()).toBe(true));
    await rest(60);
    await expect.poll(chat.onScreen, settled).toEqual(before);
  });

  it("gives way to the arrow to the end", async () => {
    const chat = await openChat();
    await act(async () => {
      chat.viewport().scrollToMessage?.("msg-9");
      chat.viewport().scrollToBottom("jump-to-bottom");
    });
    await rest(90);
    // Where the end is depends on heights this list still guesses. The jump must not pull it back.
    expect(chat.missedBy(9)).toBeGreaterThan(VIEWPORT_HEIGHT);
    expect(Math.min(...chat.onScreen().map(({ index }) => index))).toBeGreaterThan(90);
  });

  it("gives way to a newer jump", async () => {
    const chat = await openChat();
    await act(async () => {
      chat.viewport().scrollToMessage?.("msg-9");
      chat.viewport().scrollToMessage?.("msg-60");
    });
    await rest(90);
    await expect.poll(() => chat.missedBy(60), settled).toBeLessThanOrEqual(1);
  });
});

const LIFTED: KeyboardTranslationScope = {
  translation: { enabled: true, bottomClearance: 0, keyboardGap: 0 },
  measureAtRest: async () => null,
};

/**
 * The list keeps a row in place by moving an empty view far below its content. A native scroll view
 * scrolls along with that view, and here this does it.
 */
function followScrollAdjust(scroller: HTMLElement) {
  scroller.style.overflowAnchor = "none";
  const marker = [...scroller.querySelectorAll<HTMLElement>("div")].find(
    (element) => element.offsetTop > 5_000_000,
  );
  if (!marker) throw new Error("The list has no view that carries its scroll adjustment");
  let at = marker.offsetTop;
  new MutationObserver(() => {
    const moved = marker.offsetTop - at;
    at += moved;
    if (moved !== 0) scroller.scrollTop += moved;
  }).observe(marker, { attributes: true });
}

describe("showMatch", () => {
  const HEADER = 40;
  const FADE = 48;
  const KEYBOARD = 150;
  const BAR = 60;
  const CHAT_ROW_COUNT = 40;
  /** A chat under a floating header, with the find bar open: forty short rows if not told else. */
  async function openFind(tallRow?: number, first?: number[], instead?: StreamItem) {
    const strategy = createNativeStreamStrategy();
    const viewportRef = createRef<StreamViewportHandle | null>();
    const read: Array<string | null> = [];
    let rows = makeRows(first?.length ?? CHAT_ROW_COUNT).map((row) =>
      row.id === instead?.id ? instead : row,
    );
    const last = rows.length - 1;
    const styles = new Map(first?.map((height, index) => [`msg-${index}`, { height }]));
    if (tallRow !== undefined) styles.set(`msg-${tallRow}`, { height: 1000 });
    const renderRow = (item: StreamItem) => {
      const style = styles.get(item.id) ?? SHORT_ROW_STYLE;
      return <View testID={`native-row-${item.id}`} style={style} />;
    };
    const renderers: StreamRenderInput["renderers"] = {
      renderHistoryVirtualizedRow: () => null,
      renderHistoryMountedRow: renderRow,
      renderLiveHeadRow: renderRow,
      renderLiveAuxiliary: () => null,
    };
    const draw = (keyboard: number, findBarRoom = BAR) =>
      act(async () => {
        root.render(
          <Shell>
            <KeyboardTargetShiftContext.Provider value={keyboard}>
              <KeyboardTranslationContext.Provider value={LIFTED}>
                <StreamTopOverlayProvider value={HEADER}>
                  <FindBarRoomProvider value={findBarRoom}>
                    <View style={FILL}>
                      {strategy.render({
                        agentId: "agent",
                        ...mountedHistory(rows),
                        renderers,
                        listEmptyComponent: null,
                        viewportRef,
                        routeBottomAnchorRequest: null,
                        isAuthoritativeHistoryReady: true,
                        revealInitialHistory: true,
                        suppressInitialHide: true,
                        onNearBottomChange: () => {},
                        onReadingPositionChange: (id) => read.push(id),
                        onNearHistoryStart: loadNoHistory,
                        isLoadingOlderHistory: false,
                        hasOlderHistory: false,
                        olderHistoryProgressKey: null,
                        scrollEnabled: true,
                        listStyle: FILL,
                        baseListContentContainerStyle: undefined,
                        forwardListContentContainerStyle: undefined,
                        contentMaxWidth: undefined,
                      })}
                    </View>
                  </FindBarRoomProvider>
                </StreamTopOverlayProvider>
              </KeyboardTranslationContext.Provider>
            </KeyboardTargetShiftContext.Provider>
          </Shell>,
        );
      });
    await draw(0);
    followScrollAdjust(host.querySelector<HTMLElement>('[data-testid="agent-chat-scroll"]')!);
    /** A row of the first page by its number, and one of an older page by its name. */
    const nameOf = (index: number | string) => (typeof index === "number" ? `msg-${index}` : index);
    const row = (index: number | string) =>
      host.querySelector<HTMLElement>(`[data-testid="native-row-${nameOf(index)}"]`);
    await expect.poll(() => row(last)).not.toBeNull();
    await waitForCommitsToStop();
    // The reader is up in the chat: a browser drops an animated scroll that starts while the list
    // still lets go of its end.
    await act(async () => {
      host.querySelector('[data-testid="agent-chat-scroll"]')!.scrollTop = 500;
    });
    await waitForCommitsToStop();
    const show = (index: number | string, depth = 0) =>
      act(async () => viewportRef.current?.showMatch?.({ messageId: nameOf(index), depth }));
    /** The row's top in the list, which the keyboard lifts as a whole. */
    const top = (index: number | string) => {
      const element = row(index);
      if (!element) return null;
      return Math.round(element.getBoundingClientRect().top - host.getBoundingClientRect().top);
    };
    const list = () => host.querySelector('[data-testid="agent-chat-scroll"]')!;
    const offset = () => list().scrollTop;
    const contentHeight = () => list().scrollHeight;
    const dragTo = (y: number) =>
      act(async () => {
        startDrag(list());
        list().scrollTop = y;
      });
    /** The row's own content grows, as a long message does once find lifts its cap. */
    const grow = (index: number | string, height: number) =>
      act(async () => setHeight(index, height));
    /** A row that is not mounted has its height once it is. */
    const setHeight = (index: number | string, height: number) => {
      styles.set(nameOf(index), { height });
      const element = row(index);
      if (element) element.style.height = `${height}px`;
    };
    const loadOlder = (names: string[], keyboard: number) => {
      const older = names.map((id) => ({ ...rows[0], id }) as StreamItem);
      rows = [...older, ...rows];
      return draw(keyboard);
    };
    const viewport = () => viewportRef.current!;
    return {
      viewport,
      draw,
      show,
      top,
      read,
      offset,
      contentHeight,
      dragTo,
      grow,
      setHeight,
      loadOlder,
    };
  }

  const settled = { timeout: 5000 };

  it("lands clear of the header's fade, and moves clear of a keyboard that comes up later", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    // "Your messages" marks the found message, not the one above it.
    await expect.poll(() => chat.read.at(-1), settled).toBe("msg-20");
    await chat.draw(KEYBOARD);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE + KEYBOARD);
    // The keyboard goes away under the reader's finger: the match stays where it is in the list.
    await chat.draw(0);
    await nextFrame();
    expect(chat.top(20)).toBe(HEADER + FADE + KEYBOARD);
  });

  it("jumps to a match at once, and stays put for one already in view", async () => {
    const chat = await openFind();
    const passed = new Set<number>();
    await chat.show(20);
    while (chat.top(20) !== HEADER + FADE) {
      passed.add(chat.offset());
      await nextFrame();
    }
    // A glide shows the chat at a new place in every frame.
    expect(passed.size).toBeLessThan(4);
    await chat.show(21);
    await waitForCommitsToStop();
    // Not the offset: that changes when rows above the window get their real height.
    expect(chat.top(20)).toBe(HEADER + FADE);
  });

  it("gives the oldest message room above it, and takes it back when find closes", async () => {
    const chat = await openFind();
    await chat.draw(KEYBOARD);
    await chat.show(0);
    await expect.poll(() => chat.top(0), settled).toBe(HEADER + FADE + KEYBOARD);
    const height = chat.contentHeight();
    await chat.draw(0, 0);
    await expect.poll(() => chat.top(0), settled).toBeLessThan(HEADER + FADE);
    // The room itself goes too, and not only the bar's.
    await expect.poll(chat.contentHeight, settled).toBeLessThan(height - BAR - KEYBOARD / 2);
  });

  it("keeps the newest message above the find bar", async () => {
    const chat = await openFind();
    await chat.draw(KEYBOARD);
    await chat.show(CHAT_ROW_COUNT - 1);
    await expect
      .poll(() => (chat.top(CHAT_ROW_COUNT - 1) ?? 0) + SHORT_ROW_STYLE.height, settled)
      .toBe(VIEWPORT_HEIGHT - BAR);
  });

  it("leaves the chat where the reader dragged it when a keyboard comes up", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    await chat.dragTo(chat.offset() + 100);
    await waitForCommitsToStop();
    await chat.draw(KEYBOARD);
    await waitForCommitsToStop();
    expect(chat.top(20)).toBe(HEADER + FADE - 100);
  });

  it("follows the words of a message that grows once it is found", async () => {
    const chat = await openFind();
    await chat.show(20, 0.8);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    await chat.grow(20, 1000);
    const words = () => (chat.top(20) ?? 0) + 0.8 * (1000 - 48);
    await expect.poll(words, settled).toBeGreaterThan(HEADER + FADE);
    await expect.poll(words, settled).toBeLessThan(VIEWPORT_HEIGHT - BAR);
  });

  /** Whether the words show between the header's fade and the find bar, with the keyboard up. */
  function wordsAreFree(top: number | null, height: number, depth: number) {
    const from = HEADER + FADE + KEYBOARD - 1;
    const to = VIEWPORT_HEIGHT - BAR + 1;
    if (top === null) return false;
    if (height <= to - from) return top >= from && top + height <= to;
    const words = top + depth * (height - 48);
    return words >= from && words <= to;
  }

  it.each([70, 31, 5, 100])("lands on message %i, far away among unlike rows", async (index) => {
    // Rows from 40 to 900 points: nothing like the list's guess.
    const heights = Array.from({ length: 120 }, (_, at) => 40 + ((at * 337) % 860));
    const chat = await openFind(undefined, heights);
    await chat.draw(KEYBOARD);
    await chat.show(index, 0.5);
    await waitForCommitsToStop();
    expect(wordsAreFree(chat.top(index), heights[index], 0.5)).toBe(true);
  });

  const OLDER = Array.from({ length: 40 }, (_, index) => `older-${index}`);
  const pages = sample(
    recordOf({
      found: integer({ min: 0, max: OLDER.length - 1 }),
      depth: double({ min: 0.1, max: 0.9, noNaN: true }),
      heights: array(integer({ min: 20, max: 900 }), {
        minLength: OLDER.length,
        maxLength: OLDER.length,
      }),
      order: shuffledSubarray([...OLDER.keys()], { minLength: OLDER.length }),
    }),
    { seed: 559, numRuns: 8 },
  );
  it.each(pages)(
    "keeps the words of message $found in view while its page gets its sizes",
    async ({ found, depth, heights, order }) => {
      const chat = await openFind();
      await chat.draw(KEYBOARD);
      await chat.loadOlder(OLDER, KEYBOARD);
      const name = OLDER[found];
      // On web only, the list still holds the row that was read for 300 ms after rows are added.
      await waitForCommitsToStop();
      await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
      await chat.show(name, depth);
      let height = SHORT_ROW_STYLE.height;
      const isInView = () => wordsAreFree(chat.top(name), height, depth);
      await expect.poll(isInView, settled).toBe(true);
      const drawn: boolean[] = [];
      for (let next = 0; next < order.length; next += 8) {
        await nextFrame();
        for (const index of order.slice(next, next + 8)) {
          chat.setHeight(OLDER[index], heights[index]);
          if (index === found) height = heights[index];
        }
        // The list may first need more room above the match, or still have a scroll under way.
        for (let frame = 0; frame < 20 && (frame < 3 || !isInView()); frame += 1) await nextFrame();
        drawn.push(isInView());
      }
      await waitForCommitsToStop();
      drawn.push(isInView());
      expect(drawn).toEqual(drawn.map(() => true));

      const before = chat.top(name)!;
      await chat.dragTo(chat.offset() + 200);
      await waitForCommitsToStop();
      expect(chat.top(name)).toBe(before - 200);
    },
  );

  /** Rows near the match change height, as they do while a chat settles. */
  async function settleRows(
    chat: { grow: (row: number, height: number) => Promise<void> },
    rows: number[],
  ) {
    for (let height = 50; height < 90; height += 10) {
      for (const row of rows) await chat.grow(row, height);
      await waitForCommitsToStop();
    }
  }

  it("lets go of the match for the arrow to the end", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    await act(async () => chat.viewport().scrollToBottom("jump-to-bottom"));
    await settleRows(chat, [19, 20, 21, 38]);
    // The end pin is native, so how near the end this list stays says nothing.
    expect(chat.top(20) ?? -1).toBeLessThan(0);
  });

  it("lets go of the match for a jump to another message", async () => {
    const chat = await openFind();
    await chat.show(5);
    await expect.poll(() => chat.top(5), settled).toBe(HEADER + FADE);
    await act(async () => chat.viewport().scrollToMessage?.("msg-25"));
    await settleRows(chat, [5, 6, 26, 27]);
    expect(chat.top(25)).toBe(HEADER + FADE);
  });

  it("holds the match still in every frame while a row above it grows", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    await waitForCommitsToStop();
    const seen = new Set<number | null>();
    // Row 19 is behind the header's fade, so the list counts it as the first row in view.
    for (let height = 50; height < 90; height += 10) {
      chat.setHeight(19, height);
      for (let frame = 0; frame < 3; frame += 1) {
        await nextFrame();
        seen.add(chat.top(20));
      }
    }
    expect([...seen]).toEqual([HEADER + FADE]);
  });

  /** The message is in its place, and the jump goes on aiming at it for some frames. */
  async function jumpTo(chat: Awaited<ReturnType<typeof openFind>>, index: number) {
    await act(async () => chat.viewport().scrollToMessage?.(`msg-${index}`));
    await expect.poll(() => chat.top(index), settled).toBe(HEADER + FADE);
  }

  /** A jump still aiming puts the message right by itself, which would hide a missing hold. */
  async function waitForLastAim() {
    await waitForCommitsToStop();
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  }

  it("keeps the message of a jump in place while rows above it get their height late", async () => {
    const chat = await openFind();
    await jumpTo(chat, 20);
    await waitForLastAim();
    const seen = new Set<number | null>();
    // Row 19 lies behind the header, and is the first row the list sees.
    for (const [index, height] of [
      [19, 230],
      [18, 90],
      [21, 300],
      [19, 60],
    ]) {
      chat.setHeight(index, height);
      for (let frame = 0; frame < 3; frame += 1) {
        await nextFrame();
        seen.add(chat.top(20));
      }
    }
    await waitForCommitsToStop();
    expect([...seen, chat.top(20)]).toEqual([HEADER + FADE, HEADER + FADE]);
  });

  it("lets go of a match when find closes, and not of a jump", async () => {
    const chat = await openFind();
    await chat.show(20);
    await waitForLastAim();
    await act(async () => chat.viewport().showMatch?.(null));
    await chat.grow(19, 100);
    await waitForCommitsToStop();
    expect(chat.top(20)).not.toBe(HEADER + FADE);
    await jumpTo(chat, 25);
    await waitForLastAim();
    await act(async () => chat.viewport().showMatch?.(null));
    await chat.grow(24, 100);
    await waitForCommitsToStop();
    expect(chat.top(25)).toBe(HEADER + FADE);
  });

  it("holds nothing for a jump that a finger ends while it still aims", async () => {
    const chat = await openFind();
    const moved: number[] = [];
    // The finger comes a frame later each time, so it also comes during the last aim.
    for (let frames = 0; frames < 12; frames += 1) {
      await jumpTo(chat, 20);
      for (let frame = 0; frame < frames; frame += 1) await nextFrame();
      await chat.dragTo(chat.offset() - 100);
      await waitForCommitsToStop();
      const before = chat.top(20)!;
      // It is in full view above the message, so it pushes the message down.
      await chat.grow(19, 50 + frames * 10);
      await waitForCommitsToStop();
      moved.push(chat.top(20)! - before);
    }
    expect(moved).toEqual(moved.map(() => 10));
  }, 30_000);

  it("lets a finger take the chat from a jump whose rows still get their height", async () => {
    const chat = await openFind();
    await jumpTo(chat, 20);
    await waitForCommitsToStop();
    await chat.dragTo(chat.offset() + 100);
    await waitForCommitsToStop();
    await chat.grow(21, 300);
    await waitForCommitsToStop();
    expect(chat.top(20)).toBe(HEADER + FADE - 100);
  });

  it("glides the match along with a keyboard that comes up long after", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    // The match is at rest by then, and only the keyboard's own move brings it along.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
    const passed = new Set<number>();
    await chat.draw(KEYBOARD);
    while (chat.top(20) !== HEADER + FADE + KEYBOARD) {
      passed.add(chat.offset());
      await nextFrame();
    }
    expect(passed.size).toBeGreaterThan(4);
  });

  it("holds the match for another second each time a row changes height", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    const now = Date.now.bind(Date);
    let later = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now() + later);
    try {
      for (const [row, height] of [
        [22, 60],
        [19, 90],
      ]) {
        later += 700;
        await chat.grow(row, height);
        await waitForCommitsToStop();
      }
      expect(chat.top(20)).toBe(HEADER + FADE);
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  });

  it("goes to a match at once, and from the end only after the chat has let go of it", async () => {
    const chat = await openFind();
    const goesAtOnce = async (index: number) => {
      let moved = 0;
      await act(async () => {
        const from = chat.offset();
        chat.viewport().showMatch?.({ messageId: `msg-${index}`, depth: 0 });
        moved = chat.offset() - from;
      });
      await expect.poll(() => chat.top(index), settled).toBe(HEADER + FADE);
      return moved !== 0;
    };
    expect(await goesAtOnce(25)).toBe(true);
    await act(async () => chat.viewport().scrollToBottom());
    await expect.poll(() => chat.top(CHAT_ROW_COUNT - 1), settled).not.toBeNull();
    await waitForCommitsToStop();
    expect(await goesAtOnce(10)).toBe(false);
  });

  it("leaves the chat and its room alone while a finger is on it", async () => {
    const chat = await openFind();
    await chat.draw(KEYBOARD);
    await chat.show(0);
    await expect.poll(() => chat.top(0), settled).toBe(HEADER + FADE + KEYBOARD);
    await chat.dragTo(600);
    const height = chat.contentHeight();
    await chat.draw(0, 0);
    await waitForCommitsToStop();
    expect(chat.contentHeight()).toBe(height - BAR);
    expect(chat.offset()).toBe(600);
  });

  it("takes the room away without moving the text of a reader further down", async () => {
    const chat = await openFind();
    await chat.draw(KEYBOARD);
    await chat.show(0);
    await expect.poll(() => chat.top(0), settled).toBe(HEADER + FADE + KEYBOARD);
    // Until then find brings the match back.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1200)));
    await act(async () => {
      host.querySelector('[data-testid="agent-chat-scroll"]')!.scrollTop = 600;
    });
    await waitForCommitsToStop();
    const height = chat.contentHeight();
    await chat.draw(0);
    const top = chat.top(15);
    expect(top).not.toBeNull();
    const tops = new Set<number | null>();
    await chat.draw(0, 0);
    for (let frame = 0; frame < 30; frame += 1) {
      tops.add(chat.top(15));
      await nextFrame();
    }
    expect(chat.contentHeight()).toBeLessThan(height - BAR);
    expect(tops).toEqual(new Set([top]));
  });

  it("moves the chat in one direction when find closes at the oldest message", async () => {
    const chat = await openFind();
    await chat.draw(KEYBOARD);
    await chat.show(0);
    await expect.poll(() => chat.top(0), settled).toBe(HEADER + FADE + KEYBOARD);
    const height = chat.contentHeight();
    await chat.draw(0, 0);
    const tops: number[] = [];
    while (chat.contentHeight() > height - BAR - KEYBOARD / 2) {
      tops.push(chat.top(0)!);
      await nextFrame();
    }
    const beforeRoomWent = tops.at(-1)!;
    await waitForCommitsToStop();
    expect(tops.length).toBeGreaterThan(4);
    expect(Math.abs(chat.top(0)! - beforeRoomWent)).toBeLessThanOrEqual(1);
  });

  it("stops holding the match after 5 seconds, also while a reply keeps growing", async () => {
    const chat = await openFind();
    await chat.show(20);
    await expect.poll(() => chat.top(20), settled).toBe(HEADER + FADE);
    const now = Date.now.bind(Date);
    let later = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now() + later);
    try {
      for (let step = 1; step <= 7; step += 1) {
        later = step * 800;
        await chat.grow(22, 40 + step * 10);
        for (let frame = 0; frame < 3; frame += 1) await nextFrame();
      }
      const before = chat.top(20)!;
      // Not a drag, which would end it by itself.
      host.querySelector('[data-testid="agent-chat-scroll"]')!.scrollTop += 200;
      await chat.grow(30, 60);
      await waitForCommitsToStop();
      expect(chat.top(20)).toBe(before - 200);
    } finally {
      vi.mocked(Date.now).mockRestore();
    }
  });

  it("aims at the words of a long message before its height is known", async () => {
    const text = "word ".repeat(400);
    const message = { ...makeRows(1)[0], kind: "assistant_message", text } as StreamItem;
    const guess = (item: StreamItem) => estimateInitialStreamItemHeight(item, VIEWPORT_WIDTH) ?? 0;
    const height = guess(message);
    const heights = makeRows(120).map(guess);
    heights[90] = height;
    const chat = await openFind(undefined, heights, { ...message, id: "msg-90" });
    const offsets: number[] = [];
    host
      .querySelector('[data-testid="agent-chat-scroll"]')!
      .addEventListener("scroll", () => offsets.push(chat.offset()));
    await chat.show(90, 0.8);
    await waitForCommitsToStop();
    const words = (chat.top(90) ?? 0) + 0.8 * (height - 48);
    expect(words).toBeGreaterThan(HEADER + FADE);
    expect(words).toBeLessThan(VIEWPORT_HEIGHT - BAR);
    // The first scroll already goes there, not to the top of the message.
    expect(Math.abs(offsets[0] - chat.offset())).toBeLessThan(VIEWPORT_HEIGHT);
  });

  it("keeps an opened part of the found message under the finger", async () => {
    vi.stubGlobal("requestAnimationFrame", window.requestAnimationFrame.bind(window));
    vi.stubGlobal("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
    const chat = await openFind(20);
    await chat.show(20, 0.5);
    await waitForCommitsToStop();
    const before = chat.top(20);
    const open = () => chat.setHeight(20, 2600);
    await act(async () => chat.viewport().holdRow("msg-20", open, "top"));
    await waitForCommitsToStop();
    expect([before, chat.top(20)]).toEqual([before, before]);
  });

  it("shows the words far down a long message", async () => {
    const chat = await openFind(20);
    await chat.draw(KEYBOARD);
    await chat.show(20, 0.8);
    const top = HEADER + FADE + KEYBOARD;
    const bottom = VIEWPORT_HEIGHT - BAR;
    // The time row under the text is 48 points.
    const words = () => (chat.top(20) ?? 0) + 0.8 * (1000 - 48);
    await expect.poll(words, settled).toBeGreaterThan(top + 24);
    await expect.poll(words, settled).toBeLessThan(bottom - 24);
  });
});

describe("EndPinnedScrollView", () => {
  it("transitions nativeID from paseo-initial-end-pin to paseo-end-pin and omits it when unpinned", async () => {
    const renderView = (endPinMode: EndPinMode) =>
      act(() => {
        root.render(
          <EndPinnedScrollView endPinMode={endPinMode}>
            <View testID="child" />
          </EndPinnedScrollView>,
        );
      });

    renderView("initial");
    const initialAnchor = host.querySelector("#paseo-initial-end-pin");
    expect(initialAnchor).not.toBeNull();
    expect(host.querySelector("#paseo-end-pin")).toBeNull();

    renderView("following");
    const endAnchor = host.querySelector("#paseo-end-pin");
    expect(endAnchor).not.toBeNull();
    expect(host.querySelector("#paseo-initial-end-pin")).toBeNull();
    // Same slot-0 node is updated in place rather than torn down.
    expect(endAnchor).toBe(initialAnchor);

    renderView("off");
    expect(host.querySelector("#paseo-initial-end-pin")).toBeNull();
    expect(host.querySelector("#paseo-end-pin")).toBeNull();
  });
});
