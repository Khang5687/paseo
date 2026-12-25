import { useSwitchDestination } from "@/mobile-panels/switch-cover";
import { watchdog } from "@/watchdog";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  type ScrollView,
  type ScrollViewProps,
  type ViewStyle,
} from "react-native";
import {
  LegendList,
  type LegendListRef,
  type LegendListRenderItemProps,
  useSyncLayout,
} from "@legendapp/list/react-native";
import { withUnistyles } from "react-native-unistyles";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Button } from "@/components/ui/button";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useNativeSplashHold } from "@/native-splash";
import { useTranslation } from "react-i18next";
import { getStreamItemMessageId, type StreamItem } from "@/types/stream";
import type { Theme } from "@/styles/theme";
import { useStableEvent } from "@/hooks/use-stable-event";
import { afterPaintScheduler, type AfterPaintScheduler } from "@/utils/after-paint-scheduler";
import { useIsMobilePanelActive } from "@/mobile-panels/provider";
import { useCenterRegionLayout, type CenterRegionGeometry } from "@/shell-layout";
import { useFlickKeyboardDismiss } from "@/keyboard/flick-dismiss";
import { estimateRestingDockHeight } from "@/composer/dock/resting-height";
import { useKeyboardLift } from "@/keyboard/shift";
import { shouldAnimateNativeScrollToBottom } from "./native-scroll-animation";
import { useRevisedHistoryRows } from "./history-row-revision";
import { useBottomAnchorController } from "./bottom-anchor-controller";
import {
  createNativeDisclosureHold,
  disclosureAnchor,
  createEndHoldDistance,
  type EndHoldDistance,
} from "./native-disclosure-hold";
import { EndPinnedScrollView, getInitialEndPinMode, type EndPinMode } from "./native-end-pin";
import { createNewRowEstimates } from "./new-row-estimates";
import { createInitialRowEstimates } from "./initial-row-estimate";
import { createInitialDrawDistanceExpansion } from "./initial-draw-distance";
import type {
  DisclosureTriggerEdge,
  StreamRenderInput,
  StreamStrategy,
  StreamViewportHandle,
  FoundMatch,
} from "./strategy";
import { createStreamStrategy, isNearBottomForStreamRenderStrategy } from "./strategy";
import {
  isHistoryStartLoadingOperation,
  isHistoryStartVisible,
  isNativeHistoryVisible,
  type HistoryStartPaginationInput,
} from "./history-start-pagination";
import { useHistoryStartPagination } from "./use-history-start-pagination";
import { useInitialHistoryVisibilityReport } from "./use-initial-history-visibility-report";
import { nativeHistoryStartGeometry } from "./native-history-start-geometry";
import { clearOfHeaderFade, useStreamTopOverlayInset } from "./top-overlay";
import { placeMatch, rowsInViewWith, useFindBarRoom } from "./match-placement";
import {
  createHistoryStartSettleScheduler,
  type HistoryStartSettleScheduler,
} from "./history-start-settle-scheduler";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const HISTORY_START_SLOT_HEIGHT = 32;
const historyStartSlotStyle: ViewStyle = {
  alignItems: "center",
  justifyContent: "center",
  height: HISTORY_START_SLOT_HEIGHT,
  flexShrink: 0,
};
// After a landing rows still get their real sizes: those of a page that was just loaded, and the
// found message itself, whose render cap find lifts. It is over when no row changed for a while,
// and at the latest after a busy phone's worst case, since a streaming reply never stops growing.
const MATCH_QUIET_MS = 1000;
const MATCH_SETTLES_MS = 5000;
// The rows around a match get their heights off the screen first, so the chat moves only once. A
// row that does not come in this time does not hold the match back.
const MATCH_ROWS_WAIT_MS = 150;
// A wrong height above the match shifts it, so enough rows are measured there even if all are short.
const SHORT_ROW_HEIGHT = 80;
const NO_ROWS: string[] = [];
// The rows of the full reserve take longer to draw than the jump itself, so they come after it.
const LANDING_DRAW_DISTANCE = 100;
// Android draws the last steps of a glide after the list has called it done.
const GLIDE_TAIL_MS = 100;
const HISTORY_START_SETTLE_FRAMES = 2;
// Start with a viewport-only buffer so LegendList mounts fewer Markdown rows before first paint,
// then expand to the full scroll reserve once onReady fires.
const INITIAL_NATIVE_STREAM_DRAW_DISTANCE = 100;
const NATIVE_STREAM_DRAW_DISTANCE = 2000;
// Match the average rendered stream row height so doInitialAllocateContainers avoids allocating
// 2-3x too many containers before layout measurements arrive.
const ESTIMATED_NATIVE_STREAM_ITEM_SIZE = 220;
// Following resumes after a disclosure or a user scroll only from the end, so resuming never moves
// the rows the user is looking at. Web resumes within the same distance (strategy-web.tsx).
const AT_END_OFFSET_PX = 1;
// Rows that were never drawn have a guessed height, so a scroll over many of them ends beside its
// target. A far jump goes there at once, and every jump is aimed again once its rows have a height.
const ANIMATED_JUMP_SCREENS = 3;
const JUMP_CORRECTIONS = 2;
// "handled" lets links, tool calls, and copy buttons act on the first tap while the keyboard is
// open. A tap that no child claims still closes it.
const HISTORY_KEYBOARD_PERSIST_TAPS = "handled";
// A disclosure settles after this many frames without an item size change.
const DISCLOSURE_QUIET_FRAMES = 2;
const BOTTOM_ANCHOR_TRANSPORT_BEHAVIOR = Object.freeze({
  verificationDelayFrames: 2,
  verificationRetryMode: "recheck" as const,
});

type RowLayoutSyncRegistry = Map<string, () => void>;

/** The match find landed on last, or is about to. */
interface LandingMatch extends FoundMatch {
  at: number;
  /** When a row last changed its height. */
  changedAt: number;
  isInPlace: boolean;
  /** The rows it has asked for: once, as every round costs a picture. */
  rowIds: string[] | null;
}

// A disclosure toggle changes a row from the row's own state, so LegendList's container does not
// re-render and would learn the new height from onLayout a task later, a frame after the change
// painted. The row's measurement trigger, called next to the toggle, batches the measurement and
// the corrected positions into the toggle's own commit.
function RowLayoutSync(props: {
  rowId: string;
  registry: RowLayoutSyncRegistry;
  children: ReactNode;
}) {
  const { rowId, registry } = props;
  const syncLayout = useSyncLayout();
  useLayoutEffect(() => {
    registry.set(rowId, syncLayout);
    return () => {
      if (registry.get(rowId) === syncLayout) {
        registry.delete(rowId);
      }
    };
  }, [registry, rowId, syncLayout]);
  return props.children;
}

// RowLayoutSync registers mounted rows in child layout effects before this sibling runs.
function FirstCommitRows({ registry }: { registry: RowLayoutSyncRegistry }) {
  const destination = useSwitchDestination();
  useLayoutEffect(() => {
    destination?.measure?.({ rows: registry.size });
  }, [destination, registry]);
  return null;
}

// A component of its own, so a keyboard that starts to move does not render the list.
function KeyboardLiftReport({ onChange }: { onChange: (lift: number) => void }) {
  const lift = useKeyboardLift();
  useLayoutEffect(() => onChange(lift), [lift, onChange]);
  return null;
}

function distanceFromEnd(input: {
  offsetY: number;
  contentHeight: number;
  viewportHeight: number;
}): number {
  return Math.max(0, input.contentHeight - input.viewportHeight - input.offsetY);
}
const viewportStyle: ViewStyle = { flex: 1 };

function keyExtractor(item: { id: string }): string {
  return item.id;
}

function InitialDrawDistanceExpansion({ schedule }: { schedule: () => () => void }) {
  const isSidebarActive = useIsMobilePanelActive("agent-list");
  useLayoutEffect(() => {
    if (!isSidebarActive) return schedule();
  }, [schedule, isSidebarActive]);
  return null;
}

export function resolveNativeReplacementIndex(
  previousAnchorKey: string | null | undefined,
  rowIndexById: ReadonlyMap<string, number>,
  readingRowReplacements: StreamRenderInput["readingRowReplacements"],
): number | undefined {
  if (!previousAnchorKey || rowIndexById.has(previousAnchorKey)) {
    return undefined;
  }
  const replacementId = readingRowReplacements?.get(previousAnchorKey);
  return replacementId !== undefined ? rowIndexById.get(replacementId) : undefined;
}

export function computeEstimatedNativeListSize(centerLayout: CenterRegionGeometry): {
  width: number;
  height: number;
} {
  // A floating header lies over the list. Otherwise the list starts below it, and headerHeight
  // already includes the top inset.
  const headerHeight = centerLayout.chrome.floatingHeader ? 0 : centerLayout.chrome.headerHeight;
  const dockHeight = estimateRestingDockHeight(centerLayout.insets.bottom);
  return {
    width: Math.max(0, centerLayout.width),
    height: Math.max(0, centerLayout.height - headerHeight - dockHeight),
  };
}

const initialRowEstimates = createInitialRowEstimates(512);

function NativeStreamViewport(
  props: StreamRenderInput & { strategy: StreamStrategy; afterPaint: AfterPaintScheduler },
) {
  const {
    contentMaxWidth,
    readingRowReplacements,
    agentId,
    segments,
    historyRowRevision,
    liveHeadRowRevision,
    renderers,
    listEmptyComponent,
    pluginFooters,
    viewportRef,
    routeBottomAnchorRequest,
    isAuthoritativeHistoryReady,
    isInitialHistoryLoading,
    revealInitialHistory,
    suppressInitialHide,
    onInitialHistoryVisibilityChange,
    onNearBottomChange,
    onFollowingEndChange,
    onReadingPositionChange,
    onScrollOffset,
    onNearHistoryStart,
    isLoadingOlderHistory,
    hasOlderHistory,
    olderHistoryProgressKey,
    scrollEnabled,
    listStyle,
    baseListContentContainerStyle,
    bottomOverlayInset = 0,
    strategy,
    afterPaint,
  } = props;
  const isActive = useRetainedPanelActive();
  const centerLayout = useCenterRegionLayout();
  const estimatedListSize = useMemo(
    () => computeEstimatedNativeListSize(centerLayout),
    [centerLayout],
  );
  const [drawDistance, setDrawDistance] = useState(INITIAL_NATIVE_STREAM_DRAW_DISTANCE);
  const [drawDistanceExpansion] = useState(() =>
    createInitialDrawDistanceExpansion(
      {
        requestFrame: (callback) => requestAnimationFrame(callback),
        cancelFrame: (id) => cancelAnimationFrame(id),
      },
      () => setDrawDistance(NATIVE_STREAM_DRAW_DISTANCE),
    ),
  );
  const { t } = useTranslation();
  const { renderHistoryMountedRow, renderLiveHeadRow, renderLiveAuxiliary } = renderers;
  const listRef = useRef<LegendListRef>(null);
  // LegendList places the rows once, behind a hidden reveal, when the list mounts. The ref records
  // that at once. The state follows once the revealed frame is on screen, which keeps the end pin
  // swap and the draw distance expansion off that frame.
  const [isListPlaced, setIsListPlaced] = useState(false);
  const isListPlacedRef = useRef(false);
  const cancelPlacedCommitRef = useRef<(() => void) | null>(null);
  // Cancelled on unmount only: a tab retarget keeps this list, and it reports ready just once.
  useEffect(() => () => cancelPlacedCommitRef.current?.(), []);
  const streamViewportMetricsRef = useRef({
    containerKey: "native-virtualized",
    contentHeight: 0,
    viewportWidth: 0,
    viewportHeight: 0,
    offsetY: 0,
    viewportMeasuredForKey: null as string | null,
    contentMeasuredForKey: null as string | null,
  });
  const isUserScrollActiveRef = useRef(false);
  // Older messages sit at the content start.
  const scrollKeyboardDismiss = useFlickKeyboardDismiss({ farEnd: "start" });
  const userScrollEndFrameIdRef = useRef<number | null>(null);
  const isReleasedAtEndRef = useRef(false);
  const programmaticScrollEventBudgetRef = useRef(0);
  const historyStartReadyRef = useRef(false);
  const historyStartSettleSchedulerRef = useRef<HistoryStartSettleScheduler | null>(null);

  const historyItems = useMemo(() => {
    if (segments.historyVirtualized.length === 0) {
      return segments.historyMounted;
    }
    return [...segments.historyVirtualized, ...segments.historyMounted];
  }, [segments.historyMounted, segments.historyVirtualized]);
  const historyRows = useRevisedHistoryRows(historyItems, historyRowRevision);
  // Live rows are the tail of the list, so a row that finishes keeps its id, container and measured
  // size when it moves into history. A fresh identity per live-head change re-renders every live
  // row, which is how they pick up neighbour and expansion changes (`liveHeadRowRevision`).
  const liveRows = useMemo(() => {
    void liveHeadRowRevision;
    return segments.liveHead.map((item) => ({ ...item }));
  }, [segments.liveHead, liveHeadRowRevision]);
  const liveRowIds = useMemo(() => new Set(liveRows.map((item) => item.id)), [liveRows]);
  const [newRowEstimates] = useState(() => createNewRowEstimates<StreamItem>());
  const rows = useMemo(() => {
    const nextRows = [...historyRows, ...liveRows];
    newRowEstimates.noteRows(nextRows);
    return nextRows;
  }, [newRowEstimates, historyRows, liveRows]);
  const rowIndexById = useMemo(() => new Map(rows.map((item, index) => [item.id, index])), [rows]);
  const lastReadingAnchorRef = useRef<{ key: string; offset: number } | null>(null);
  const isEndPinnedRef = useRef(false);
  const columnWidth = Math.min(estimatedListSize.width, contentMaxWidth ?? estimatedListSize.width);
  const getEstimatedItemSize = useStableEvent(
    (item: StreamItem) =>
      newRowEstimates.estimate(item) ?? initialRowEstimates.estimate(agentId, columnWidth, item),
  );
  const getHistoryStartPaginationInput = useStableEvent((): HistoryStartPaginationInput => {
    const metrics = streamViewportMetricsRef.current;
    const hasMeasuredViewport =
      metrics.viewportMeasuredForKey === metrics.containerKey &&
      metrics.contentMeasuredForKey === metrics.containerKey;
    const geometry = nativeHistoryStartGeometry({
      contentHeight: metrics.contentHeight,
      viewportHeight: metrics.viewportHeight,
      offsetY: metrics.offsetY,
      topOverlayInset,
    });
    return {
      ...geometry,
      hasOlderHistory,
      isLoadingOlderHistory,
      // Reveal an already-filled measured viewport immediately; keep waiting on
      // rAF before auto-fetching older pages on underfilled views.
      isReady:
        isActive &&
        isAuthoritativeHistoryReady &&
        (historyStartReadyRef.current || !geometry.isUnderfilled) &&
        hasMeasuredViewport,
      progressKey: olderHistoryProgressKey,
    };
  });
  const { state: historyStartPaginationState, controller: historyStartPagination } =
    useHistoryStartPagination({
      initiallyVisible: !isInitialHistoryLoading,
      read: getHistoryStartPaginationInput,
      load: async () => onNearHistoryStart(),
      scheduleSettle: () => scheduleHistoryStartSettle(),
    });
  const evaluateHistoryStart = useStableEvent(() => historyStartPagination.update());
  const disposeHistoryStart = useStableEvent(() => historyStartPagination.dispose());
  const isHistoryStartSettling = useStableEvent(
    () => historyStartPagination.state.status === "settling",
  );
  const finishInitialFill = useStableEvent(() => historyStartPagination.reveal());
  const historyStartVisible = isHistoryStartVisible(
    historyStartPaginationState.visible,
    Boolean(revealInitialHistory),
  );
  // The ref, not the state: placement commits after the paint it is reported before.
  const reportInitialHistoryVisibility = useInitialHistoryVisibilityReport(
    isListPlacedRef.current && historyStartVisible,
    onInitialHistoryVisibilityChange,
    agentId,
  );
  const retryHistoryStart = useStableEvent(() => historyStartPagination.rearm());
  const scheduleHistoryStartSettle = useStableEvent(() => {
    let scheduler = historyStartSettleSchedulerRef.current;
    if (!scheduler) {
      scheduler = createHistoryStartSettleScheduler({
        settleFrames: HISTORY_START_SETTLE_FRAMES,
        requestFrame: requestAnimationFrame,
        cancelFrame: cancelAnimationFrame,
        isSettling: () => isHistoryStartSettling(),
        isLoading: () => getHistoryStartPaginationInput().isLoadingOlderHistory,
        onSettle: () => historyStartPagination.settle(),
      });
      historyStartSettleSchedulerRef.current = scheduler;
    }
    scheduler.schedule();
  });

  const clearPendingUserScrollEnd = useCallback(() => {
    if (userScrollEndFrameIdRef.current !== null) {
      cancelAnimationFrame(userScrollEndFrameIdRef.current);
      userScrollEndFrameIdRef.current = null;
    }
  }, []);

  const getBottomAnchorTransportBehavior = useCallback(() => BOTTOM_ANCHOR_TRANSPORT_BEHAVIOR, []);

  const scrollToBottom = useCallback(
    (animated: boolean) => {
      programmaticScrollEventBudgetRef.current = 3;
      const metrics = streamViewportMetricsRef.current;
      // The native scroll view finds its end from the content it has mounted, and the end pin holds
      // it from there. LegendList's own scrollToEnd keeps re-aiming at the end its JS sizes predict
      // until it lands, which runs ahead of the mount and scrolls the end out of view.
      const list = listRef.current;
      list?.cancelScroll();
      // The scroll component is `EndPinnedScrollView`, a ScrollView.
      (list?.getNativeScrollRef() as ScrollView | undefined)?.scrollToEnd({
        animated:
          animated &&
          shouldAnimateNativeScrollToBottom({
            distanceFromEnd: distanceFromEnd(metrics),
            viewportHeight: metrics.viewportHeight,
            drawDistance: NATIVE_STREAM_DRAW_DISTANCE,
          }),
      });
      const endOffsetY = Math.max(0, metrics.contentHeight - metrics.viewportHeight);
      streamViewportMetricsRef.current = { ...metrics, offsetY: endOffsetY };
      onNearBottomChange(true);
    },
    [onNearBottomChange],
  );

  const bottomAnchorController = useBottomAnchorController({
    agentId,
    routeRequest: routeBottomAnchorRequest,
    isAuthoritativeHistoryReady,
    renderStrategy: "legend-stream",
    getTransportBehavior: getBottomAnchorTransportBehavior,
    getMeasurementState: () => streamViewportMetricsRef.current,
    isNearBottom: () => {
      const metrics = streamViewportMetricsRef.current;
      return isNearBottomForStreamRenderStrategy({
        strategy,
        offsetY: metrics.offsetY,
        threshold: 32,
        contentHeight: metrics.contentHeight,
        viewportHeight: metrics.viewportHeight,
      });
    },
    scrollToBottom,
  });

  const [rowLayoutSyncRegistry] = useState<RowLayoutSyncRegistry>(() => new Map());
  const isAtEnd = useStableEvent(
    () => distanceFromEnd(streamViewportMetricsRef.current) <= AT_END_OFFSET_PX,
  );
  // A hold on the content end mounts the end pin while detached (`holdRow`). The release reads the
  // tracked distance instead of the offset: the content size reaches JS before the pin's scroll does.
  const [endHold, setEndHold] = useState<{ rowId: string; distance: EndHoldDistance } | null>(null);
  const releaseDisclosure = useStableEvent(() => {
    setEndHold(null);
    bottomAnchorController.releaseDisclosure({
      isAtEnd: endHold ? endHold.distance.current() <= AT_END_OFFSET_PX : isAtEnd(),
    });
  });
  const [disclosureHold] = useState(() =>
    createNativeDisclosureHold({
      quietFrames: DISCLOSURE_QUIET_FRAMES,
      requestFrame: requestAnimationFrame,
      cancelFrame: cancelAnimationFrame,
      onRelease: releaseDisclosure,
    }),
  );
  const cancelDisclosureHold = useStableEvent(() => {
    disclosureHold.cancel();
    setEndHold(null);
  });
  useEffect(() => () => cancelDisclosureHold(), [cancelDisclosureHold]);
  // The hold detaches the controller in the same event as `apply`, so the toggle's commit already
  // has end following off and LegendList anchoring on the held row, or on the row below it for a
  // trigger on the row's bottom edge. The row's measurement trigger makes that same commit carry
  // the row's new height. While following, a bottom trigger keeps following: the end pin holds the
  // content end, and with it the bottom of the row, in the frame the new height mounts.
  // The last row's bottom is the content end, which LegendList cannot anchor. The end pin can, from
  // any offset, but only once it is mounted: a pin that mounts with the new height anchors nothing.
  // So the toggle lands a frame after the pin's commit, whose mount runs before the frame's timers.
  const latestDisclosureAnchor = useStableEvent(
    (rowId: string, triggerEdge: DisclosureTriggerEdge) =>
      disclosureAnchor(rows, rowId, triggerEdge),
  );
  const holdRow = useStableEvent(
    (rowId: string, apply: () => void, triggerEdge: DisclosureTriggerEdge) => {
      const applyAndMeasure = () => {
        apply();
        rowLayoutSyncRegistry.get(rowId)?.();
      };
      if (triggerEdge === "bottom" && bottomAnchorController.mode === "sticky-bottom") {
        applyAndMeasure();
        return;
      }
      const anchor = disclosureAnchor(rows, rowId, triggerEdge);
      // The held row owns the offset now, also when it is the message find landed on.
      matchRef.current = null;
      bottomAnchorController.holdForDisclosure();
      if (anchor.kind === "row" || !isListPlacedRef.current) {
        setEndHold(null);
        disclosureHold.hold(anchor);
        applyAndMeasure();
        return;
      }
      setEndHold({
        rowId,
        distance: createEndHoldDistance(distanceFromEnd(streamViewportMetricsRef.current)),
      });
      disclosureHold.holdNextFrame(
        () => latestDisclosureAnchor(rowId, triggerEdge),
        (latestAnchor) => {
          if (latestAnchor.kind === "row") setEndHold(null);
          applyAndMeasure();
        },
      );
    },
  );
  const handleItemSizeChanged = useStableEvent(
    (info: { size: number; previous: number; itemKey: string; itemData: StreamItem }) => {
      // Later measurements include transient disclosure and expansion state.
      if (!isListPlacedRef.current) {
        initialRowEstimates.noteMeasured(agentId, columnWidth, info.itemData, info.size);
      }
      newRowEstimates.noteMeasured(info.itemData, info.size);
      disclosureHold.noteItemSizeChanged();
      const match = settlingMatch();
      if (match) match.changedAt = Date.now();
    },
  );
  const settlingMatch = () => {
    const match = matchRef.current;
    if (!match) return null;
    const now = Date.now();
    const settles = now - match.changedAt < MATCH_QUIET_MS && now - match.at < MATCH_SETTLES_MS;
    return settles ? match : null;
  };
  const shouldRestorePosition = useStableEvent((item: StreamItem) => {
    const anchorRowId = disclosureHold.anchorRowId();
    if (anchorRowId !== null) return item.id === anchorRowId;
    // The list would keep the first row in view, which may be one above the match under the header.
    // It moves the rows back in the frame they change; `watch` in `showMatch` comes a frame later.
    // Before the chat is there, it is the reader's place that stays.
    const match = settlingMatch();
    return !match?.isInPlace || getStreamItemMessageId(item) === match.messageId;
  });
  // One owner keeps the scroll offset at any moment:
  // - Before the list has placed its rows for the agent: when end-pinned, `EndPinnedScrollView`
  //   pins the native offset to the end on layout (`paseo-initial-end-pin`) and LegendList settles
  //   synchronously once sizes and `onContentSizeChange` match (`nativeInitialEndPin`). The content
  //   does not count as measured yet (`handleContentSizeChange`).
  // - Following the end: the end pin. Rows added, rows resized and footer changes never scroll from
  //   JS; the pin holds the end in the frame the change mounts. The controller scrolls only for a
  //   viewport resize (the composer growing or shrinking), which the pin cannot see, and for an
  //   explicit jump, and both go to the native end (`scrollToBottom`). The keyboard does not resize
  //   the viewport: it translates the list with the composer. LegendList's end keeping stays off: it
  //   scrolls to the end its JS sizes predict, which runs ahead of the native mount, so it lands
  //   short of the real end and the controller reads that as the user scrolling away.
  // - A disclosure hold: the held row. The hold detaches the controller, which removes the pin, and
  //   LegendList keeps only the held row in place, or the row below it when the trigger sits on the
  //   held row's bottom edge. A bottom-edge hold while following leaves the end pin in charge, and
  //   one on the last row mounts the pin for the hold: the row's bottom is the content end.
  // - A user scroll: the finger. The controller detaches for the gesture, so streamed lines grow below
  //   the rows the user is dragging, and resumes following if the gesture ends at the end.
  // - A match that find just landed on: its row, until the rows settle. LegendList keeps that row in
  //   place, and `showMatch` puts it back when it left the free area all the same.
  // - Detached: the visible rows. LegendList keeps the first visible row in place, so history loading
  //   above or rows growing below leave what the user is reading where it is.
  const isFollowingEnd = bottomAnchorController.mode === "sticky-bottom";
  useLayoutEffect(() => {
    onFollowingEndChange?.(isFollowingEnd);
  }, [isFollowingEnd, onFollowingEndChange]);
  // An end hold pins the end only while its row's bottom is the end. A reply landing below the row
  // drops the pin in the commit that mounts the reply, so the reply grows below the held row.
  const isEndHeld =
    endHold !== null && disclosureAnchor(rows, endHold.rowId, "bottom").kind === "end";
  const isEndPinned = isFollowingEnd || isEndHeld;
  isEndPinnedRef.current = isEndPinned;
  const usesInitialEndPin = getInitialEndPinMode() !== "none";
  let endPinMode: EndPinMode = "off";
  if (isEndPinned) {
    if (isListPlaced) {
      endPinMode = "following";
    } else if (usesInitialEndPin) {
      endPinMode = "initial";
    }
  }
  const pinsEnd = endPinMode === "following";
  const initialPinsEnd = endPinMode === "initial";
  const maintainVisibleContentPosition = useMemo(
    () => (isEndPinned ? false : { data: true, size: true, shouldRestorePosition }),
    [isEndPinned, shouldRestorePosition],
  );
  // A new identity re-renders LegendList's scroll component, which is how the pin follows the mode.
  const renderScrollComponent = useCallback(
    (scrollProps: ScrollViewProps) => (
      <EndPinnedScrollView {...scrollProps} endPinMode={endPinMode} />
    ),
    [endPinMode],
  );
  const topOverlayInset = useStreamTopOverlayInset();
  const findBarRoom = useFindBarRoom();
  // Only a found message too near the start to reach its place adds room, until find closes.
  const [matchTopRoom, setMatchTopRoom] = useState(0);
  // No keyboard inset: one committed after the keyboard settles moves every row when the end pin is
  // not holding the offset (docs/agent-stream-disclosure.md).
  const listContentContainerStyle = useMemo(
    () => [
      baseListContentContainerStyle,
      {
        paddingTop: topOverlayInset + matchTopRoom,
        paddingBottom: Math.max(bottomOverlayInset, findBarRoom),
      },
    ],
    [baseListContentContainerStyle, bottomOverlayInset, findBarRoom, matchTopRoom, topOverlayInset],
  );

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      historyStartReadyRef.current = true;
      evaluateHistoryStart();
    });
    return () => {
      cancelAnimationFrame(frame);
      clearPendingUserScrollEnd();
      disposeHistoryStart();
      historyStartSettleSchedulerRef.current?.cancel();
      historyStartSettleSchedulerRef.current = null;
    };
  }, [clearPendingUserScrollEnd, disposeHistoryStart, evaluateHistoryStart]);

  // Where the message being read starts: a jump lands here, and the row here is the one being read.
  const readingLine = clearOfHeaderFade(topOverlayInset);
  const jumpIdRef = useRef(0);
  // Only one thing aims the list. A jump lets go of find's match, and a match ends a jump.
  const matchRef = useRef<LandingMatch | null>(null);
  // Following output stops first, so the end pin lets go before the list moves.
  const land = (aim: (isFirst: boolean) => Promise<void> | null) => {
    matchRef.current = null;
    bottomAnchorController.detachByUser();
    jumpIdRef.current += 1;
    const jumpId = jumpIdRef.current;
    const aimUntilRight = async () => {
      for (let tries = 0; tries <= JUMP_CORRECTIONS; tries += 1) {
        // A finger on the list, the arrow to the end or another jump ends this one.
        if (jumpIdRef.current !== jumpId) return;
        await aim(tries === 0);
      }
    };
    requestAnimationFrame(() => void aimUntilRight());
  };

  // A jump to one message, such as the question a withdrawn question's line names.
  const aimAtMessage = useStableEvent((messageId: string, isFirst: boolean) => {
    const list = listRef.current;
    const index = rows.findIndex((item) => getStreamItemMessageId(item) === messageId);
    if (!list || index < 0) return null;
    const { positionAtIndex, scroll, scrollLength } = list.getState();
    const distance = Math.abs(positionAtIndex(index) - scroll);
    return list.scrollToIndex({
      index,
      animated: isFirst && distance < ANIMATED_JUMP_SCREENS * scrollLength,
      viewPosition: 0,
      viewOffset: readingLine,
    });
  });
  const scrollToMessage = useStableEvent((messageId: string) => {
    if (!rows.some((item) => getStreamItemMessageId(item) === messageId)) return;
    land((isFirst) => aimAtMessage(messageId, isFirst));
  });

  const returnToPlace = useStableEvent((place: { key: string; offset: number }) => {
    if (!rowIndexById.has(place.key)) return false;
    land(
      () =>
        listRef.current?.scrollToKey({
          key: place.key,
          animated: false,
          viewPosition: 0,
          viewOffset: -place.offset,
        }) ?? null,
    );
    return true;
  });
  const rememberPlace = useStableEvent(() => {
    const place = listRef.current?.anchorVisibleContent({ hold: false });
    return place ? () => returnToPlace(place) : null;
  });

  const readingRowId = (anchor: { key: string; offset: number } | null) => {
    const list = listRef.current;
    let index = anchor ? rowIndexById.get(anchor.key) : undefined;
    if (!anchor || index === undefined || !list) return anchor?.key ?? null;
    const { positionAtIndex } = list.getState();
    const line = positionAtIndex(index) + anchor.offset + readingLine + 1;
    while (index + 1 < rows.length && positionAtIndex(index + 1) <= line) index += 1;
    return rows[index]?.id ?? null;
  };

  const keyboardLiftRef = useRef(0);
  // The scroll that is bringing the match into place. The list may hold it back until new rows have
  // settled and a second one would start that wait again, so the place is checked when it is done.
  const matchAimRef = useRef<{ match: LandingMatch; done: Promise<void>; glides: boolean } | null>(
    null,
  );
  // These stay mounted wherever the chat is, so they have their heights before it moves there. There
  // are none once the match has settled.
  const [matchRowIds, setMatchRowIds] = useState(NO_ROWS);
  const alwaysRender = useMemo(() => ({ keys: matchRowIds }), [matchRowIds]);
  const placeCurrentMatch = useStableEvent((how?: "glide" | "room-added") => {
    const match = matchRef.current;
    const list = listRef.current;
    if (!match || !list) return null;
    const index = rows.findIndex((item) => getStreamItemMessageId(item) === match.messageId);
    if (index < 0) return null;
    const state = list.getState();
    const { viewportHeight } = streamViewportMetricsRef.current;
    const { viewOffset, topRoom, inView } = placeMatch({
      coveredTop: readingLine + keyboardLiftRef.current,
      coveredBottom: findBarRoom,
      viewportHeight,
      rowTop: topOverlayInset + HISTORY_START_SLOT_HEIGHT + (state.positionAtIndex(index) ?? 0),
      // A guess at a long message's height lands near its words, and not at its top first.
      rowHeight: state.sizeAtIndex(index) ?? getEstimatedItemSize(rows[index]) ?? 0,
      depth: match.depth,
      topRoom: matchTopRoom,
      // As the list counts it, like the row's place.
      contentHeight: state.contentLength,
      // When rows above shrink near the start, the list counts on past 0, where native stops.
      scrollOffset: Math.max(0, state.scroll),
    });
    const isGliding = matchAimRef.current?.glides === true;
    const isMoving = isGliding || isUserScrollActiveRef.current;
    // Android moves the offset along with added room, and the list hears of it later.
    if (inView && !isMoving && how !== "room-added") {
      match.isInPlace = true;
      return null;
    }
    if (!match.isInPlace && !hasMatchRows(match, index)) return null;
    if (topRoom > matchTopRoom) {
      // The commit that adds the room places the match again.
      setMatchTopRoom(topRoom);
      return null;
    }
    // Android would finish a glide over a jump.
    const animated = how === "glide" || isGliding;
    const done = list.scrollToIndex({ index, animated, viewPosition: 0, viewOffset });
    const aim = { match, done, glides: animated };
    matchAimRef.current = aim;
    void done.then(() => {
      if (matchAimRef.current !== aim) return undefined;
      matchAimRef.current = null;
      match.isInPlace = true;
      return undefined;
    });
    return done;
  });
  /** Whether the rows that will show with the match have their heights. If not, it asks for them. */
  const hasMatchRows = (match: LandingMatch, index: number) => {
    const state = listRef.current?.getState();
    if (!state || Date.now() - match.at > MATCH_ROWS_WAIT_MS) return true;
    const isMeasured = (id: string) => {
      const at = rowIndexById.get(id);
      // A row that has left the chat has nothing to wait for.
      if (at === undefined) return true;
      return rowLayoutSyncRegistry.has(id) && state.sizeAtIndex(at) !== undefined;
    };
    if (match.rowIds) return match.rowIds.every(isMeasured);
    const above = readingLine + keyboardLiftRef.current;
    const { first, last } = rowsInViewWith({
      index,
      rowCount: rows.length,
      heightAt: (at) => {
        const known = state.sizeAtIndex(at);
        if (known !== undefined) return known;
        if (at < index) return SHORT_ROW_HEIGHT;
        return getEstimatedItemSize(rows[at]) ?? ESTIMATED_NATIVE_STREAM_ITEM_SIZE;
      },
      above,
      below: streamViewportMetricsRef.current.viewportHeight - above,
    });
    match.rowIds = rows.slice(first, last + 1).map((row) => row.id);
    if (match.rowIds.every(isMeasured)) return true;
    setMatchRowIds(match.rowIds);
    return false;
  };
  const isAimingAtMatch = () =>
    matchAimRef.current !== null && matchAimRef.current.match === matchRef.current;
  const showMatch = useStableEvent((match: FoundMatch | null) => {
    if (!match) {
      matchRef.current = null;
      return;
    }
    if (!rows.some((item) => getStreamItemMessageId(item) === match.messageId)) return;
    land(() => (isAimingAtMatch() ? null : placeCurrentMatch()));
    const at = Date.now();
    const found = { ...match, at, changedAt: at, isInPlace: false, rowIds: null };
    matchRef.current = found;
    // No end pin has to let go first, so the chat need not wait for the mark to be drawn.
    if (!isEndPinnedRef.current) placeCurrentMatch();
    // The rows around it may move it out of the free area while they get their sizes.
    const watch = () => {
      if (matchRef.current !== null && matchRef.current !== found) return;
      const isSettling = settlingMatch() === found;
      if (isSettling && !isAimingAtMatch()) placeCurrentMatch();
      // More rows under a moving finger would shift the chat.
      if (isSettling || isUserScrollActiveRef.current) requestAnimationFrame(watch);
      else setMatchRowIds(NO_ROWS);
    };
    requestAnimationFrame(watch);
  });
  const passedRoomRef = useRef(false);
  useLayoutEffect(() => {
    if (matchTopRoom > 0) {
      requestAnimationFrame(() => placeCurrentMatch("room-added"));
      return;
    }
    if (!passedRoomRef.current) return;
    passedRoomRef.current = false;
    // Only iOS moves the offset back along with room that goes.
    if (Platform.OS === "ios") return;
    const list = listRef.current;
    list?.cancelScroll();
    (list?.getNativeScrollRef() as ScrollView | undefined)?.scrollTo({ y: 0, animated: false });
  }, [matchTopRoom, placeCurrentMatch]);
  // Room that goes while it is on screen makes the text jump, so the chat glides past it first. A
  // reader further down does not see it, and it goes once he comes back up to it.
  const releaseMatchTopRoom = useStableEvent(() => {
    const list = listRef.current;
    if (!list || matchTopRoom === 0 || findBarRoom > 0 || isUserScrollActiveRef.current) return;
    const { contentHeight, viewportHeight } = streamViewportMetricsRef.current;
    if (contentHeight - viewportHeight < matchTopRoom) {
      setMatchTopRoom(0);
      return;
    }
    const { scroll } = list.getState();
    if (scroll > matchTopRoom + 1) return;
    // It would pull against the glide.
    matchRef.current = null;
    if (scroll >= matchTopRoom - 1) {
      passedRoomRef.current = true;
      setMatchTopRoom(0);
      return;
    }
    const jumpId = jumpIdRef.current;
    const checkAgain = () => {
      if (jumpIdRef.current === jumpId) releaseMatchTopRoom();
    };
    void list
      .scrollToOffset({ offset: matchTopRoom, animated: true })
      .then(() => setTimeout(checkAgain, GLIDE_TAIL_MS));
  });
  useEffect(() => {
    if (findBarRoom === 0) releaseMatchTopRoom();
  }, [findBarRoom, releaseMatchTopRoom]);
  // A closing keyboard lets the match down with the chat, still clear of the header.
  const handleKeyboardLift = useStableEvent((lift: number) => {
    const rises = lift > keyboardLiftRef.current;
    keyboardLiftRef.current = lift;
    if (rises && findBarRoom > 0) requestAnimationFrame(() => placeCurrentMatch("glide"));
  });

  useEffect(() => {
    const handle: StreamViewportHandle = {
      scrollToBottom: (reason = "jump-to-bottom") => {
        jumpIdRef.current += 1;
        matchRef.current = null;
        bottomAnchorController.requestLocalAnchor({
          agentId,
          reason,
        });
      },
      prepareForViewportChange: () => {
        bottomAnchorController.prepareForStickyViewportChange();
      },
      holdRow,
      scrollToMessage,
      rememberPlace,
      showMatch,
    };
    viewportRef.current = handle;
    return () => {
      if (viewportRef.current === handle) {
        viewportRef.current = null;
      }
    };
  }, [
    agentId,
    bottomAnchorController,
    holdRow,
    rememberPlace,
    scrollToMessage,
    showMatch,
    viewportRef,
  ]);

  // The scroll-to-bottom button shows whenever following would not resume on its own. A detached
  // list resumes only from the end, so the button shows anywhere short of it. While following, the
  // offset can trail content growth for a frame, so the controller's wider threshold keeps the
  // button from flashing.
  const publishNearBottom = useStableEvent(() => {
    // Before initial placement finishes, offsetY is still 0 while contentHeight is full; reporting
    // that transient state flashes the scroll-to-bottom button for a frame on reveal.
    if (!isListPlacedRef.current) return;
    const metrics = streamViewportMetricsRef.current;
    onNearBottomChange(
      bottomAnchorController.mode === "detached"
        ? distanceFromEnd(metrics) <= AT_END_OFFSET_PX
        : isNearBottomForStreamRenderStrategy({
            strategy,
            offsetY: metrics.offsetY,
            threshold: 32,
            contentHeight: metrics.contentHeight,
            viewportHeight: metrics.viewportHeight,
          }),
    );
  });

  // Following starts and stops without a scroll, for example when a disclosure hold begins short of
  // the end, and the button follows it.
  useEffect(() => {
    publishNearBottom();
  }, [isFollowingEnd, publishNearBottom]);

  const isScrollEventNearBottom = useStableEvent(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
      return isNearBottomForStreamRenderStrategy({
        strategy,
        offsetY: contentOffset.y,
        threshold: 32,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      });
    },
  );

  const isScrollEventAtEnd = useStableEvent((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    return (
      distanceFromEnd({
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      }) <= AT_END_OFFSET_PX
    );
  });

  useLayoutEffect(() => {
    if (isEndPinned || !isListPlacedRef.current || disclosureHold.anchorRowId() !== null) {
      lastReadingAnchorRef.current =
        isEndPinned || !isListPlacedRef.current
          ? null
          : (listRef.current?.anchorVisibleContent({ hold: false }) ?? null);
      return;
    }
    const previousAnchor = lastReadingAnchorRef.current;
    const targetIndex = resolveNativeReplacementIndex(
      previousAnchor?.key,
      rowIndexById,
      readingRowReplacements,
    );
    if (targetIndex !== undefined) {
      void listRef.current?.scrollToIndex({
        index: targetIndex,
        animated: false,
        viewPosition: 0,
      });
    }
    lastReadingAnchorRef.current = listRef.current?.anchorVisibleContent({ hold: false }) ?? null;
  }, [disclosureHold, isEndPinned, readingRowReplacements, rowIndexById, rows]);

  const handleScroll = useStableEvent((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const previousOffsetY = streamViewportMetricsRef.current.offsetY;
    scrollKeyboardDismiss.onScroll(event);

    streamViewportMetricsRef.current = {
      contentHeight: Math.max(0, contentSize.height),
      viewportWidth: Math.max(0, layoutMeasurement.width),
      viewportHeight: Math.max(0, layoutMeasurement.height),
      containerKey: "native-virtualized",
      offsetY: contentOffset.y,
      viewportMeasuredForKey: "native-virtualized",
      contentMeasuredForKey: "native-virtualized",
    };
    const nearBottom = isScrollEventNearBottom(event);
    publishNearBottom();
    if (!isEndPinnedRef.current && isListPlacedRef.current) {
      lastReadingAnchorRef.current = listRef.current?.anchorVisibleContent({ hold: false }) ?? null;
      onReadingPositionChange?.(readingRowId(lastReadingAnchorRef.current));
      onScrollOffset?.(contentOffset.y);
    }

    evaluateHistoryStart();

    // Ignore placement-time scroll events (e.g. initial end-pin clamping an overestimate) so they
    // cannot detach end-following before the list settles. Real user drags detach in
    // `handleScrollBeginDrag`.
    if (!isListPlacedRef.current) {
      return;
    }

    if (
      !isUserScrollActiveRef.current &&
      programmaticScrollEventBudgetRef.current > 0 &&
      distanceFromEnd({
        offsetY: contentOffset.y,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      }) <= 8
    ) {
      programmaticScrollEventBudgetRef.current -= 1;
    } else {
      programmaticScrollEventBudgetRef.current = 0;
      bottomAnchorController.handleScrollNearBottomChange({
        nextIsNearBottom: nearBottom,
        scrollDelta: contentOffset.y - previousOffsetY,
      });
    }
  });

  const handleScrollBeginDrag = useStableEvent((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    finishInitialFill();
    clearPendingUserScrollEnd();
    isUserScrollActiveRef.current = true;
    jumpIdRef.current += 1;
    matchRef.current = null;
    scrollKeyboardDismiss.onScrollBeginDrag(event);
    // The gesture takes the viewport from a disclosure hold. Size changes from a streaming row can
    // keep the hold's quiet frames from ever passing, and a held row that scrolls away would leave
    // no row LegendList may anchor a history page on. The gesture's end decides following.
    cancelDisclosureHold();
    bottomAnchorController.beginUserScroll();
    historyStartPagination.rearm();
    // The reserve follows the gesture. Expanding the buffer here shifted the measured
    // content and returned the viewport to the end during an Android fling.
    drawDistanceExpansion.pauseForScroll();
  });

  useEffect(() => {
    if (revealInitialHistory) finishInitialFill();
  }, [finishInitialFill, revealInitialHistory]);

  // A gesture ends at the end when the finger lifts at or past it, or when its momentum stops there.
  // A release past the end bounces back to it on iOS, and lines that land during the bounce scroll
  // in as they do while following. Momentum stopping short of the end, or output that arrived below
  // the viewport before the decision, leaves the list detached.
  // Drag end is deferred a frame so momentum can take ownership.
  const handleScrollEndDrag = useStableEvent((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollKeyboardDismiss.onScrollEndDrag(event);
    isReleasedAtEndRef.current = isScrollEventAtEnd(event);

    clearPendingUserScrollEnd();
    userScrollEndFrameIdRef.current = requestAnimationFrame(() => {
      userScrollEndFrameIdRef.current = null;
      isUserScrollActiveRef.current = false;
      bottomAnchorController.endUserScroll({
        isAtEnd: isReleasedAtEndRef.current || isAtEnd(),
      });
      drawDistanceExpansion.resumeAfterScroll();
      releaseMatchTopRoom();
    });
  });

  const handleMomentumScrollBegin = useStableEvent(() => {
    clearPendingUserScrollEnd();
  });

  const handleMomentumScrollEnd = useStableEvent(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      // Android can emit momentum-end after a programmatic anchor correction.
      // Only momentum that still owns the user gesture may settle scroll intent.
      if (!isUserScrollActiveRef.current) {
        return;
      }
      clearPendingUserScrollEnd();
      isUserScrollActiveRef.current = false;
      bottomAnchorController.endUserScroll({
        isAtEnd: isReleasedAtEndRef.current || isScrollEventAtEnd(event),
      });
      drawDistanceExpansion.resumeAfterScroll();
      releaseMatchTopRoom();
    },
  );

  const handleListLayout = useStableEvent((event: LayoutChangeEvent) => {
    const previousViewportWidth = streamViewportMetricsRef.current.viewportWidth;
    const previousViewportHeight = streamViewportMetricsRef.current.viewportHeight;
    const viewportWidth = Math.max(0, event.nativeEvent.layout.width);
    const viewportHeight = Math.max(0, event.nativeEvent.layout.height);
    streamViewportMetricsRef.current = {
      ...streamViewportMetricsRef.current,
      containerKey: "native-virtualized",
      viewportWidth,
      viewportHeight,
      viewportMeasuredForKey: "native-virtualized",
    };
    bottomAnchorController.handleViewportMetricsChange({
      previousViewportWidth,
      viewportWidth,
      previousViewportHeight,
      viewportHeight,
    });
    evaluateHistoryStart();
  });

  const handleContentSizeChange = useStableEvent((_width: number, height: number) => {
    const nextContentHeight = Math.max(0, height);
    streamViewportMetricsRef.current = {
      ...streamViewportMetricsRef.current,
      containerKey: "native-virtualized",
      contentHeight: nextContentHeight,
      contentMeasuredForKey: isListPlacedRef.current ? "native-virtualized" : null,
    };
    endHold?.distance.noteContentSize(streamViewportMetricsRef.current);
    bottomAnchorController.handleContentSizeChange();
    // Content growing below a detached viewport moves the end away without a scroll event.
    if (
      bottomAnchorController.mode === "detached" &&
      streamViewportMetricsRef.current.viewportHeight > 0
    ) {
      publishNearBottom();
    }
    evaluateHistoryStart();
    if (isHistoryStartSettling()) {
      scheduleHistoryStartSettle();
    }
  });

  const handleListPlaced = useStableEvent(() => {
    isListPlacedRef.current = true;
    cancelPlacedCommitRef.current?.();
    cancelPlacedCommitRef.current = afterPaint.schedule(() => setIsListPlaced(true));
    const metrics = streamViewportMetricsRef.current;
    // LegendList records the authoritative settled offset before firing `onReady`; read it
    // directly when native initial end-pinning settles without an `onScroll` event.
    const settledScroll = usesInitialEndPin ? listRef.current?.getState().scroll : undefined;
    const nextOffsetY =
      settledScroll !== undefined &&
      Number.isFinite(settledScroll) &&
      !isUserScrollActiveRef.current
        ? settledScroll
        : metrics.offsetY;
    streamViewportMetricsRef.current = {
      ...metrics,
      offsetY: nextOffsetY,
      contentMeasuredForKey: "native-virtualized",
    };
    bottomAnchorController.handleContentSizeChange();
    evaluateHistoryStart();
    // Report readiness immediately when the list finishes placing rows so compact switches lift
    // their cover without waiting on extra layout-effect commits.
    if (
      isNativeHistoryVisible(
        true,
        historyStartPagination.state.visible,
        Boolean(revealInitialHistory),
      )
    ) {
      reportInitialHistoryVisibility(true);
    }
  });

  useEffect(() => {
    evaluateHistoryStart();
    if (isHistoryStartSettling()) {
      scheduleHistoryStartSettle();
    }
  }, [
    evaluateHistoryStart,
    hasOlderHistory,
    isActive,
    isAuthoritativeHistoryReady,
    isLoadingOlderHistory,
    olderHistoryProgressKey,
    scheduleHistoryStartSettle,
    isHistoryStartSettling,
  ]);

  // LegendList re-renders a mounted row only when its item or `extraData` changes, not when
  // renderItem does. Item identity carries content and display changes (`useRevisedHistoryRows`);
  // `extraData` carries the history renderer, whose identity changes with the history layout (a
  // reply gaining its completed footer when the next prompt arrives) and keeps its row's item.
  // StreamRow's memo limits that pass to the rows whose layout item changed.
  const renderItem = useStableEvent(
    ({ item, index }: LegendListRenderItemProps<StreamItem>): ReactElement => (
      <RowLayoutSync rowId={item.id} registry={rowLayoutSyncRegistry}>
        {liveRowIds.has(item.id)
          ? renderLiveHeadRow(item, index - historyRows.length, segments.liveHead)
          : renderHistoryMountedRow(item, index, historyItems)}
      </RowLayoutSync>
    ),
  );

  const liveAuxiliaryContent = useMemo(() => {
    const liveAuxiliary = renderLiveAuxiliary();
    if (!pluginFooters && !liveAuxiliary) {
      return undefined;
    }
    return (
      <View>
        {pluginFooters}
        {liveAuxiliary}
      </View>
    );
  }, [pluginFooters, renderLiveAuxiliary]);

  const historyStartContent = useMemo(() => {
    const isLoadingOperation = isHistoryStartLoadingOperation(historyStartPaginationState);
    return (
      <View style={historyStartSlotStyle} testID="older-history-slot">
        {isLoadingOperation && (
          <View testID="load-older-history-spinner">
            <ThemedLoadingSpinner size="small" uniProps={foregroundMutedColorMapping} />
          </View>
        )}
        {!isLoadingOperation &&
          historyStartPaginationState.status === "failed" &&
          hasOlderHistory && (
            <Button variant="ghost" size="sm" onPress={retryHistoryStart}>
              {t("paneFind.retry")}
            </Button>
          )}
      </View>
    );
  }, [historyStartPaginationState, hasOlderHistory, retryHistoryStart, t]);

  // The launch splash stays up until the visible conversation has placed its rows. A hidden first
  // fill means the cache had no history, so it waits on the host and shows its own loading state.
  useNativeSplashHold(isActive && !isListPlaced);
  const canExpandDrawDistance =
    drawDistance < NATIVE_STREAM_DRAW_DISTANCE && isActive && isListPlaced && historyStartVisible;
  return (
    <View style={viewportStyle}>
      <LegendList<StreamItem>
        ref={listRef}
        data={rows}
        renderItem={renderItem}
        extraData={renderHistoryMountedRow}
        keyExtractor={keyExtractor}
        testID="agent-chat-scroll"
        nativeID="agent-chat-scroll-native-virtualized"
        ListHeaderComponent={historyStartContent}
        ListEmptyComponent={(listEmptyComponent ?? undefined) as ReactElement | undefined}
        ListFooterComponent={liveAuxiliaryContent}
        contentContainerStyle={listContentContainerStyle}
        automaticallyAdjustContentInsets={false}
        automaticallyAdjustsScrollIndicatorInsets={false}
        contentInsetAdjustmentBehavior="never"
        style={[listStyle, { opacity: historyStartVisible ? 1 : 0 }]}
        onLayout={handleListLayout}
        onScroll={handleScroll}
        onScrollBeginDrag={handleScrollBeginDrag}
        onScrollEndDrag={handleScrollEndDrag}
        onMomentumScrollBegin={handleMomentumScrollBegin}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        scrollEventThrottle={16}
        keyboardDismissMode={scrollKeyboardDismiss.keyboardDismissMode}
        keyboardShouldPersistTaps={HISTORY_KEYBOARD_PERSIST_TAPS}
        onContentSizeChange={handleContentSizeChange}
        onItemSizeChanged={handleItemSizeChanged}
        onReady={handleListPlaced}
        maintainVisibleContentPosition={maintainVisibleContentPosition}
        alwaysRender={alwaysRender}
        // EndPinnedScrollView pins the native scroll offset on the UI thread; project LegendList's
        // virtual window to the new end in the same commit so bottom rows mount before teleport.
        projectWindowToEnd={pinsEnd}
        nativeInitialEndPin={initialPinsEnd}
        renderScrollComponent={renderScrollComponent}
        // Keep per-item mounts: rows are heterogeneous (without getItemType) and hold local
        // useState/useRef (PlanCard, TodoListCard, MarkdownRenderer, LabelShimmer); LegendList
        // still reuses off-screen container slots (`normalCandidates`) while keying by itemKey.
        recycleItems={false}
        alignItemsAtEnd
        initialScrollAtEnd
        estimatedListSize={estimatedListSize}
        suppressInitialHide={suppressInitialHide}
        estimatedItemSize={ESTIMATED_NATIVE_STREAM_ITEM_SIZE}
        drawDistance={
          matchRowIds.length > 0 ? Math.min(drawDistance, LANDING_DRAW_DISTANCE) : drawDistance
        }
        getEstimatedItemSize={getEstimatedItemSize}
        scrollEnabled={scrollEnabled}
        showsVerticalScrollIndicator
      />
      <KeyboardLiftReport onChange={handleKeyboardLift} />
      {watchdog ? <FirstCommitRows registry={rowLayoutSyncRegistry} /> : null}
      {canExpandDrawDistance ? (
        <InitialDrawDistanceExpansion schedule={drawDistanceExpansion.schedule} />
      ) : null}
    </View>
  );
}

export function createNativeStreamStrategy({
  afterPaint = afterPaintScheduler,
}: { afterPaint?: AfterPaintScheduler } = {}): StreamStrategy {
  const strategy = createStreamStrategy({
    render: (renderInput) => (
      <NativeStreamViewport {...renderInput} strategy={strategy} afterPaint={afterPaint} />
    ),
    orderTailReverse: false,
    orderHeadReverse: false,
    assistantTurnTraversalStep: -1,
    edgeSlot: "footer",
    historyLiveBoundaryEdge: "last",
    liveHeadHistoryBoundaryEdge: "first",
    frameChildOrder: "content-then-footer",
    bottomAnchorTransportBehavior: BOTTOM_ANCHOR_TRANSPORT_BEHAVIOR,
    disableParentScrollOnInlineDetailsExpansion: false,
    anchorBottomOnContentSizeChange: false,
    animateManualScrollToBottom: true,
    useVirtualizedList: true,
    isNearBottom: (input) => distanceFromEnd(input) <= input.threshold,
    getBottomOffset: (metrics) => Math.max(0, metrics.contentHeight - metrics.viewportHeight),
  });
  return strategy;
}
