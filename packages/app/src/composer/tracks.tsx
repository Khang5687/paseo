import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
  useContext,
} from "react";
import { Pressable, Text, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Clock from "lucide-react-native/icons/clock";
import Hourglass from "lucide-react-native/icons/hourglass";
import {
  MENU_ITEM_HEIGHT,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuSurface,
  MenuTrigger,
  useMenuContext,
  useMenuDepth,
  useMenuSurface,
  type MenuPageDefinition,
  type MenuTriggerState,
} from "@/components/ui/menu";
import { StatusRing } from "@/components/status-ring";
import { StatusWaitingRing } from "@/components/status-ring/waiting";
import { bySizing, resolveLayoutValue } from "@/components/ui/control-geometry";
import {
  HorizontalScrollFade,
  useHorizontalScrollBoundary,
} from "@/components/ui/horizontal-scroll-boundary";
import { STATUS_RING_HALO_INSET } from "@/components/status-ring/geometry";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { usePanelAwareHorizontalScrollGesture } from "@/mobile-panels/gestures";
import { getStatusDotColor, type StatusDotBucket } from "@/utils/status-dot-color";
import {
  STATUS_INDICATOR_ALERT_SIZE,
  STATUS_INDICATOR_FILLED_DOT_SIZE,
} from "@/utils/status-indicator-geometry";
import { SPACING, type Theme } from "@/styles/theme";
import { pillStyles } from "@/components/ui/pill";
import {
  COMPOSER_PILL_CLEARANCE,
  ComposerPillRowContext,
  useComposerPillLook,
  useSharesPillRow,
  type ComposerPillRow,
} from "./pill-styles";
import { boundsOf } from "./bounds";
import { usePillRowStart } from "./pill-row-start";
import { PillRowTaps, usePillRowTap } from "./pill-row-taps";
import { COMPOSER_STATUS_LINE_SLOP, useComposerStatusLine } from "./status-line";

const ThemedClock = withUnistyles(Clock);
const ThemedHourglass = withUnistyles(Hourglass);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const waitingIconMapping = (theme: Theme) => ({
  color: getStatusDotColor({ theme, bucket: "waiting" }) ?? undefined,
});

/**
 * The strip of pills where a pane's ambient trackers and plugin actions live.
 *
 * Trackers expose a count and a detail panel; plugin actions expose their own icon and text.
 * Trackers used to be stacked cards, so every one of them pushed the composer further down the
 * pane. Built-in and contributed pills share this one-line rail and its deterministic geometry
 * on every platform.
 *
 * On wide layouts the bar floats over the transcript with no background, so content remains
 * visible underneath. Its host gives the scroll viewport a small bottom inset for as long as the
 * bar is mounted, with or without pills: that keeps the final footer clear, and pills that come
 * and go every turn do not move the transcript. Inside a `ComposerStatusLine` (the phone) it is
 * part of the composer's layout instead, and needs no inset.
 */
export function ComposerTrackBar({
  children,
  trackViewportRef,
  trailing = null,
}: {
  children: ReactNode;
  trackViewportRef?: RefObject<View | null>;
  /** Stands at the far end. The pills end before it, so none lies under it. */
  trailing?: ReactNode;
}): ReactElement {
  const isCompact = useIsCompactFormFactor();
  const scrollGesture = usePanelAwareHorizontalScrollGesture();
  const scrollBoundary = useHorizontalScrollBoundary();
  // In the phone's status line the bar is part of the composer's layout, not an overlay, and it
  // tells the line whether it has any pill to show.
  const statusLine = useComposerStatusLine();
  const [pillCount, setPillCount] = useState(0);
  const hasPills = pillCount > 0;
  useLayoutEffect(() => {
    statusLine?.reportPills(hasPills);
    return () => statusLine?.reportPills(false);
  }, [hasPills, statusLine]);
  const [rowWidth, setRowWidth] = useState<number | null>(null);
  const [pillsWidth, setPillsWidth] = useState<number | null>(null);
  const addPill = useCallback(() => {
    setPillCount((count) => count + 1);
    return () => setPillCount((count) => count - 1);
  }, []);
  const handleRowLayout = useCallback(
    (event: LayoutChangeEvent) => setRowWidth(event.nativeEvent.layout.width),
    [],
  );
  const handlePillsLayout = useCallback(
    (event: LayoutChangeEvent) => setPillsWidth(event.nativeEvent.layout.width),
    [],
  );
  const hasOnePill = pillCount === 1;
  const { showStart, scrollRef, touch } = usePillRowStart();
  const [taps] = useState(() => new PillRowTaps());
  const roomRef = useRef<View>(null);
  const pillsRef = useRef<View>(null);
  const placeAtStart = useCallback((pill: View) => {
    const room = boundsOf(roomRef.current);
    const pills = boundsOf(pillsRef.current);
    const place = boundsOf(pill);
    return room && pills && place && { ...place, x: room.x + place.x - pills.x };
  }, []);
  const pillRow = useMemo<ComposerPillRow>(
    () => ({
      addPill,
      hasOnePill,
      width: rowWidth,
      pillsWidth,
      showStart,
      placeAtStart,
      taps,
    }),
    [addPill, hasOnePill, pillsWidth, placeAtStart, rowWidth, showStart, taps],
  );
  const pills = <ComposerPillRowContext value={pillRow}>{children}</ComposerPillRowContext>;
  return (
    <View
      style={
        statusLine ? styles.lineBar : [styles.bar, isCompact ? styles.barCompact : styles.barWide]
      }
      dataSet={statusLine ? undefined : CHAT_COLUMN_RAIL_DATASET}
      pointerEvents="box-none"
    >
      <View ref={trackViewportRef} style={styles.trackViewport} pointerEvents="box-none">
        <View
          ref={roomRef}
          style={[styles.trackRoom, statusLine && styles.trackRoomLine]}
          pointerEvents="box-none"
          onLayout={handleRowLayout}
        >
          <HorizontalScrollFade hidden={scrollBoundary.hidden} style={styles.trackScroller}>
            {(fade) => (
              <GestureDetector gesture={scrollGesture}>
                <Animated.ScrollView
                  {...fade.props}
                  {...touch}
                  ref={scrollRef}
                  testID="composer-track-scroll"
                  style={[styles.trackScroller, fade.style]}
                  horizontal
                  keyboardShouldPersistTaps="handled"
                  showsHorizontalScrollIndicator={false}
                  onLayout={scrollBoundary.onLayout}
                  onContentSizeChange={scrollBoundary.onContentSizeChange}
                  onScroll={scrollBoundary.onScroll}
                  scrollEventThrottle={16}
                >
                  <View
                    ref={pillsRef}
                    style={[styles.track, statusLine && styles.trackLine]}
                    pointerEvents="box-none"
                    onLayout={isCompact ? handlePillsLayout : undefined}
                  >
                    {pills}
                  </View>
                </Animated.ScrollView>
              </GestureDetector>
            )}
          </HorizontalScrollFade>
        </View>
        {trailing}
      </View>
    </View>
  );
}

export interface ComposerTrackPillSegment {
  /** Leading mark — a dot, or the running ring. `null` draws the text on its own. */
  bucket: StatusDotBucket | null;
  /** A glyph in place of the bucket's mark, for a pill that says what it holds, not a state. */
  icon?: ReactElement;
  /** Short enough to stay on one line alongside its siblings: "1 failed", "2/7 tasks", "3". */
  text: string;
  /**
   * Draws a clock in place of the bucket's mark, for work that waits for a time rather than
   * running. The bucket still says what state the work is in.
   */
  scheduled?: boolean;
  /**
   * Draws an hourglass in place of the running ring, for a turn that is blocked on a job rather
   * than working.
   */
  waiting?: boolean;
  /** A small bar after the text, for work that knows how far along it is (a script job). */
  progress?: ComposerTrackProgressProps;
  /** Said after the text and never cut with it: "+2 more". */
  suffix?: string;
  /**
   * What a phone says instead while other pills stand in the row, so that they fit beside this
   * one. The panel has the rest.
   */
  shared?: { text: string; suffix?: string };
}

export interface ComposerTrackPillProps {
  /**
   * The agent or target the pill's panel belongs to. Changing it closes an open panel without
   * unmounting the pill trigger.
   */
  targetKey?: string;
  /**
   * The whole pill, left to right, at most one segment per state. One segment is the common case;
   * a tracker whose children are in several states at once gives each state its own mark so none
   * of them is hidden behind the others.
   */
  segments: readonly ComposerTrackPillSegment[];
  /** Sheet header on compact; on wide screens the popover's title row, followed by the segments. */
  panelTitle: string;
  testID: string;
  /** Spell out anything the segments abbreviate — a bare count reads as nothing out loud. */
  accessibilityLabel?: string;
  /** Panel body. Rendered into a popover on wide screens and a sheet on compact ones. */
  children: ReactNode;
  /** Pages a row can open in place of the list (`ComposerTrackRow` `opensPage`). */
  pages?: readonly MenuPageDefinition[];
  /**
   * Said after the title on wide screens in place of the segments' text, when they repeat it;
   * null says the title alone (the panel body carries the status).
   */
  panelStatus?: string | null;
  /** Controls for the whole panel, at the end of its title. They stay while the list scrolls. */
  panelTrailing?: ReactNode;
  /**
   * The text is what he has to read, so the pill gets more of the line: on a phone, all that the
   * other pills leave.
   */
  roomy?: boolean;
  /**
   * The body scrolls by itself: a `ComposerTrackScroll`, and after it what has to stay on the
   * screen however long the list is, such as Send.
   */
  ownScroll?: boolean;
  /** Controls the panel; left out, the pill opens and closes it alone. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** It opens with the cursor in a field of the panel. */
  startsInField?: boolean;
  /** It only says something: no button, and nothing opens. */
  isStill?: boolean;
}

/**
 * The widest a pill gets. A long label (a held question's reason) ends in "…" instead of filling
 * the row and pushing the next pill out of view; the panel shows the full text. On a phone a pill
 * with no other beside it has nothing to push away, so it may fill the row.
 */
const PILL_MAX_WIDTH = { compact: 200, wide: 320, roomyCompact: 320, roomyWide: 480 } as const;
/**
 * A roomy pill that the others leave less than this says nothing any more; the row scrolls then.
 * One per row: two would size themselves by each other.
 */
const ROOMY_PILL_MIN_WIDTH = 120;
/** On each side of the pills. On a phone narrower than the widest pill, the pill ends there too. */
const BAR_INSET = SPACING[4];

/**
 * Size of the panel, not the pill: the pill is capped at `PILL_MAX_WIDTH`, the panel is not. The
 * ceiling is generous because the rows carry real content — a subagent's task description, a
 * task's active form — and there is nothing above the composer competing for the space. The
 * surface still shrinks to its content and clamps to the viewport.
 */
const PANEL_MIN_WIDTH = 280;
const PANEL_MAX_WIDTH = 620;
const PANEL_MAX_HEIGHT = 440;
/**
 * Gap between the pill and its panel. Small, because the panel's title row already says what it
 * is; a wider gap made it read as a stray card instead of the pill's own list.
 */
const PANEL_OFFSET = 6;

/**
 * The popover's title row: the panel title and the pill's own text, "Subagents · 1 working". The
 * sheet already draws `sheetTitle` in its header, so it gets no second one.
 */
function ComposerTrackPanelTitle({
  title,
  segments,
  status,
  trailing,
  testID,
}: {
  title: string;
  segments: readonly ComposerTrackPillSegment[];
  status?: string | null;
  trailing?: ReactNode;
  testID: string;
}): ReactElement | null {
  const { presentation } = useMenuContext("ComposerTrackPill");
  if (presentation === "sheet") {
    return null;
  }
  let after = segments.map((segment) => segment.text);
  if (status !== undefined) after = status === null ? [] : [status];
  const label = <MenuLabel testID={testID}>{[title, ...after].join(" · ")}</MenuLabel>;
  if (!trailing) return label;
  return (
    <View style={styles.panelTitle}>
      <View style={styles.panelTitleLabel}>{label}</View>
      {trailing}
    </View>
  );
}

export function ComposerTrackPill({
  targetKey,
  segments,
  panelTitle,
  testID,
  accessibilityLabel,
  children,
  pages,
  panelStatus,
  panelTrailing,
  roomy = false,
  ownScroll = false,
  open: controlledOpen,
  onOpenChange,
  startsInField,
  isStill = false,
}: ComposerTrackPillProps): ReactElement {
  const [targetOpen, setTargetOpen] = useKeyedState(targetKey ?? "", false);
  const followsTarget = targetKey !== undefined && controlledOpen === undefined;
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setTargetOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange, setTargetOpen],
  );
  return (
    <MenuRoot
      compactMode="sheet"
      open={followsTarget ? targetOpen : controlledOpen}
      onOpenChange={followsTarget ? handleOpenChange : onOpenChange}
      startsInField={startsInField}
    >
      <ComposerTrackPillTrigger
        segments={segments}
        testID={testID}
        accessibilityLabel={accessibilityLabel ?? segments.map((segment) => segment.text).join(" ")}
        roomy={roomy}
        isStill={isStill}
      />
      <MenuSurface
        side="top"
        align="start"
        offset={PANEL_OFFSET}
        sheetTitle={panelTitle}
        sheetTrailing={panelTrailing}
        pages={pages}
        minWidth={PANEL_MIN_WIDTH}
        maxWidth={PANEL_MAX_WIDTH}
        maxHeight={PANEL_MAX_HEIGHT}
        scrollable={!ownScroll}
        testID={`${testID}-panel`}
      >
        <ComposerTrackPanelTitle
          title={panelTitle}
          segments={segments}
          status={panelStatus}
          trailing={panelTrailing}
          testID={`${testID}-panel-title`}
        />
        {children}
      </MenuSurface>
    </MenuRoot>
  );
}

function ComposerTrackPillTrigger({
  segments,
  testID,
  accessibilityLabel,
  roomy,
  isStill,
}: {
  segments: readonly ComposerTrackPillSegment[];
  testID: string;
  accessibilityLabel: string;
  roomy: boolean;
  isStill: boolean;
}): ReactElement {
  const { open } = useMenuContext("ComposerTrackPill");
  const accessibilityState = useMemo(() => ({ expanded: open }), [open]);
  // React Native Web does not map `accessibilityState.expanded` to `aria-expanded`, so the web
  // attribute is set by hand — the same workaround header toggles use.
  const ariaExpandedProps = isWeb ? { "aria-expanded": open } : null;
  const { body: pillBody, label: pillLabel, touchSlop } = useComposerPillLook();
  const allowsPress = usePillRowTap(testID);
  const isCompact = useIsCompactFormFactor();
  const { width: windowWidth } = useWindowDimensions();
  const row = useContext(ComposerPillRowContext);
  const rowWidth = row?.width ?? windowWidth - 2 * BAR_INSET;
  const isAlone = row?.hasOnePill ?? false;
  const sharesRow = useSharesPillRow();
  const [ownWidth, setOwnWidth] = useState<number | null>(null);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setOwnWidth(event.nativeEvent.layout.width),
    [],
  );
  const pillsWidth = row?.pillsWidth ?? null;
  // The others' width does not hang on this pill's, so this settles in one step.
  const othersWidth = ownWidth === null || pillsWidth === null ? null : pillsWidth - ownWidth;
  const compactWidth = useMemo(() => {
    if (isAlone) return { maxWidth: rowWidth };
    const widest = Math.min(
      roomy ? PILL_MAX_WIDTH.roomyCompact : PILL_MAX_WIDTH.compact,
      windowWidth - 2 * BAR_INSET,
    );
    if (!roomy || othersWidth === null) return { maxWidth: widest };
    const left = Math.max(ROOMY_PILL_MIN_WIDTH, rowWidth - othersWidth);
    return { maxWidth: Math.min(widest, left) };
  }, [isAlone, othersWidth, roomy, rowWidth, windowWidth]);
  const wideWidth = roomy ? styles.pillRoomyWide : styles.pillWide;
  const pillStyle = useCallback(
    ({ hovered, pressed, open: isOpen }: MenuTriggerState) => [
      pillBody,
      isCompact ? compactWidth : wideWidth,
      (hovered || pressed || isOpen) && pillStyles.bodyActive,
    ],
    [pillBody, isCompact, compactWidth, wideWidth],
  );
  const labelStyle = useMemo(
    () => [pillLabel, styles.segmentLabel, open && pillStyles.labelActive],
    [open, pillLabel],
  );
  const suffixStyle = useMemo(
    () => [pillLabel, styles.segmentSuffix, open && pillStyles.labelActive],
    [open, pillLabel],
  );

  const content = (
    <View style={styles.segments}>
      {segments.map((segment, index) => {
        const { text, suffix } = (sharesRow && segment.shared) || segment;
        return (
          <View
            key={segment.bucket ?? "plain"}
            style={styles.segment}
            testID={`${testID}-segment-${index}`}
          >
            {segment.icon ?? (
              <ComposerTrackMark
                bucket={segment.bucket}
                scheduled={segment.scheduled}
                waiting={segment.waiting}
              />
            )}
            <Text style={labelStyle} numberOfLines={1}>
              {text}
            </Text>
            {suffix ? <Text style={suffixStyle}>{suffix}</Text> : null}
            {segment.progress ? <ComposerTrackProgress {...segment.progress} /> : null}
          </View>
        );
      })}
    </View>
  );
  if (isStill) {
    return (
      <View testID={testID} style={[pillBody, isCompact ? compactWidth : wideWidth]}>
        {content}
      </View>
    );
  }
  return (
    <MenuTrigger
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={accessibilityState}
      {...ariaExpandedProps}
      style={pillStyle}
      allowsPress={allowsPress}
      onLayout={isCompact && roomy ? handleLayout : undefined}
      hitSlop={touchSlop.hitSlop}
    >
      {touchSlop.area}
      {content}
    </MenuTrigger>
  );
}

/**
 * Actions that apply to the whole panel rather than one row — bulk archive today. Still rows:
 * they live on a menu surface, and a bordered button inside a list of menu items reads as a
 * foreign object. The divider is what separates them from the list, not their chrome.
 *
 * They go above the rows because the pointer arrives from the pill below. Reaching a bulk action
 * means travelling past every row it affects, which is the right price for it, and it cannot sit
 * under a thumb that was aiming for the nearest subagent.
 */
export function ComposerTrackActions({
  children,
  /** False when the list below is empty — a divider with nothing under it separates nothing. */
  divided = true,
}: {
  children: ReactNode;
  divided?: boolean;
}): ReactElement {
  return (
    <>
      {children}
      {divided ? <MenuSeparator /> : null}
    </>
  );
}

export interface ComposerTrackRowProps {
  /** A function child receives the row's own hover/press state, for hover-revealed actions. */
  children: ReactNode | ((state: { active: boolean }) => ReactNode);
  /** Rows that open something are pressable and fill on press or hover. A read-only row is not. */
  onPress?: () => void;
  /**
   * Dismiss the panel when this row is chosen. Same name, same default as `MenuItem`, because it
   * is the same decision: a row that navigates away is done with the panel, a row whose result
   * lands inside the panel is not.
   */
  closeOnSelect?: boolean;
  /**
   * A page of the panel this row opens in place of the list, instead of running `onPress`. The
   * panel stays open: Back returns to the list.
   */
  opensPage?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

/**
 * One line in a track panel. Every track uses it, so a subagent and a task sit on the same rail
 * and the same rhythm however different their contents are — the panels are one surface family,
 * not one design per tracker.
 *
 * Hover lives on the outer plain View and press on the inner Pressable, per docs/hover.md: rows
 * carry action buttons, and a Pressable tracking its own hover fights every Pressable inside it.
 *
 * A press is a menu selection, not a bare callback: the panel is a menu surface, so dismissal —
 * and on iOS the wait for UIKit to finish tearing the sheet down before the action runs — belongs
 * to the engine that opened it. The row only decides whether choosing it ends the panel.
 */
export function ComposerTrackRow({
  children,
  onPress,
  closeOnSelect = true,
  opensPage,
  disabled = false,
  accessibilityLabel,
  testID,
}: ComposerTrackRowProps): ReactElement {
  const { selectItem, openSub } = useMenuContext("ComposerTrackRow");
  const { registerSubAnchor } = useMenuSurface("ComposerTrackRow");
  const depth = useMenuDepth();
  const [hovered, setHovered] = useState(false);
  // A page opens beside its row on a popover, so the surface has to know where the row is.
  const anchorRef = useRef<View>(null);
  useEffect(() => {
    if (opensPage) registerSubAnchor(opensPage, anchorRef);
  }, [opensPage, registerSubAnchor]);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const handleSelect = useCallback(() => {
    if (opensPage) {
      selectItem(() => openSub({ id: opensPage, depth }), false);
      return;
    }
    selectItem(onPress, closeOnSelect);
  }, [closeOnSelect, depth, onPress, openSub, opensPage, selectItem]);

  const itemDataSet = useMemo(
    () => ({ menuItem: "true", menuDisabled: disabled ? "true" : "false" }),
    [disabled],
  );

  const renderRow = useCallback(
    (active: boolean) => (
      <View style={active ? styles.rowActive : styles.row}>
        {typeof children === "function" ? children({ active }) : children}
      </View>
    ),
    [children],
  );
  const renderPressed = useCallback(
    ({ pressed }: { pressed: boolean }) => renderRow(hovered || pressed),
    [hovered, renderRow],
  );

  if (!onPress && !opensPage) {
    return <View accessibilityLabel={accessibilityLabel}>{renderRow(false)}</View>;
  }

  return (
    <View
      ref={anchorRef}
      collapsable={false}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <Pressable
        accessibilityRole="menuitem"
        dataSet={itemDataSet}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        disabled={disabled}
        onPress={handleSelect}
      >
        {renderPressed}
      </Pressable>
    </View>
  );
}

export interface ComposerTrackProgressProps {
  /** 0 to 1. */
  fraction: number;
  /** Past its expected end: the bar is full and striped instead of growing. */
  striped?: boolean;
  /** The panel's full-width bar instead of the pill's short one. */
  wide?: boolean;
  testID?: string;
}

const PROGRESS_STRIPES = 10;
const STRIPED_DATASET = { striped: "true" } as const;
const PLAIN_DATASET = { striped: "false" } as const;

/** How far along a piece of work is, in the running blue. Shared by the pill and its panel. */
export function ComposerTrackProgress({
  fraction,
  striped = false,
  wide = false,
  testID,
}: ComposerTrackProgressProps): ReactElement {
  const width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%` as const;
  return (
    <View
      style={wide ? styles.progressWide : styles.progress}
      testID={testID}
      dataSet={striped ? STRIPED_DATASET : PLAIN_DATASET}
    >
      {striped ? (
        Array.from({ length: PROGRESS_STRIPES }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed stripes that never reorder.
          <View key={index} style={index % 2 === 0 ? styles.stripe : styles.stripeFaint} />
        ))
      ) : (
        <View style={[styles.progressFill, { width }]} />
      )}
    </View>
  );
}

/**
 * A segment's state mark. Running is the ring every other running indicator in the app uses; the
 * rest are the dot it grows from.
 *
 * Each one is sized to the glyph you can see rather than to a slot wide enough for the largest of
 * them. The mark leads the pill, so a box wider than its glyph is padding on both sides at once:
 * it holds the dot off the pill's leading edge while the label runs flush to the trailing one, and
 * it opens a gap to its own label as wide as the gap to the next segment. The ring's halo is
 * knockout for marks that sit on top of an icon, and nothing sits under this one, so it comes off
 * too — leaving every mark's visible edge on the same rail whatever state it is in.
 */
export function ComposerTrackMark({
  bucket,
  scheduled = false,
  waiting = false,
}: {
  bucket: StatusDotBucket | null;
  scheduled?: boolean;
  waiting?: boolean;
}): ReactElement | null {
  if (scheduled) {
    return <ThemedClock size={STATUS_INDICATOR_ALERT_SIZE} uniProps={mutedIconMapping} />;
  }
  if (waiting) {
    return <ThemedHourglass size={STATUS_INDICATOR_ALERT_SIZE} uniProps={waitingIconMapping} />;
  }
  if (!bucket) {
    return null;
  }
  if (bucket === "running") {
    return (
      <View style={styles.ringMark}>
        <StatusRing />
      </View>
    );
  }
  if (bucket === "waiting") {
    return (
      <View style={styles.ringMark}>
        <StatusWaitingRing />
      </View>
    );
  }
  return <View style={dotColorStyle(bucket)} />;
}

function dotColorStyle(bucket: Exclude<StatusDotBucket, "running" | "waiting">) {
  switch (bucket) {
    case "needs_input":
      return styles.dotNeedsInput;
    case "needs_command":
      return styles.dotNeedsCommand;
    case "failed":
      return styles.dotFailed;
    case "attention":
      return styles.dotAttention;
    case "done":
      return styles.dotDone;
  }
}

const styles = StyleSheet.create((theme) => {
  // Colours come from the one bucket-to-colour map so the pill cannot drift from the status dots
  // everywhere else, and are baked into each variant so the style prop stays a stable object.
  const statusDot = (bucket: Exclude<StatusDotBucket, "running" | "waiting">) => ({
    width: STATUS_INDICATOR_FILLED_DOT_SIZE,
    height: STATUS_INDICATOR_FILLED_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: getStatusDotColor({ theme, bucket, showDoneAsInactive: true }) ?? undefined,
  });

  // The rail every panel row sits on: inset from the panel edge so the fill is a rounded block
  // inside it, and tall enough that revealing an action button cannot resize the row.
  //
  // Touch and pointer sizing differ here and only here. A finger needs the row a menu row gets
  // on touch (`MENU_ITEM_HEIGHT` is always its touch value at `xs`); a pointer does not, and the
  // popover keeps its density.
  const trackRow = {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: bySizing({
      touch: resolveLayoutValue(MENU_ITEM_HEIGHT, { compactLayout: true }),
      pointer: 32,
    }),
    marginHorizontal: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: bySizing({ touch: theme.spacing[2], pointer: theme.spacing[1] }),
    borderRadius: theme.borderRadius.md,
  } as const;

  return {
    bar: {
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: "center",
      paddingHorizontal: BAR_INSET,
    },
    barCompact: {
      paddingBottom: COMPOSER_PILL_CLEARANCE.compact,
    },
    barWide: {
      paddingBottom: COMPOSER_PILL_CLEARANCE.wide,
    },
    lineBar: {
      minWidth: 0,
    },
    trackViewport: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[2],
      width: "100%",
      maxWidth: theme.contentMaxWidth,
      minWidth: 0,
      flexGrow: 0,
      flexShrink: 1,
    },
    trackRoom: { flex: 1, minWidth: 0 },
    // A scroller cuts its pills' touch room off at its own edge, so it is as high as that room and
    // the line stays as low as its pills.
    trackRoomLine: {
      marginTop: -COMPOSER_STATUS_LINE_SLOP.top,
      marginBottom: -COMPOSER_STATUS_LINE_SLOP.bottom,
    },
    trackLine: {
      paddingTop: COMPOSER_STATUS_LINE_SLOP.top,
      paddingBottom: COMPOSER_STATUS_LINE_SLOP.bottom,
    },
    // Only as wide as its pills, so the rest of the row passes touches to the transcript. The
    // scroller can't use box-none for that: Android's horizontal ScrollView won't scroll with it.
    trackScroller: {
      alignSelf: "flex-start",
      // Web sizes a flex-start scroller to its content, so without a cap it overflows the bar.
      maxWidth: "100%",
    },
    track: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.spacing[1],
    },
    panelTitle: {
      flexDirection: "row",
      alignItems: "center",
      paddingRight: theme.spacing[2],
    },
    panelTitleLabel: { flex: 1, minWidth: 0 },
    row: trackRow,
    rowActive: { ...trackRow, backgroundColor: theme.colors.surface2 },
    // Segments sit twice as far apart as a mark sits from its own text, so a count reads as
    // belonging to the mark on its left rather than to the words on its right.
    segments: {
      flexDirection: "row",
      alignItems: "center",
      flexShrink: 1,
      minWidth: 0,
      gap: theme.spacing[4],
    },
    segment: {
      flexDirection: "row",
      alignItems: "center",
      flexShrink: 1,
      minWidth: 0,
      gap: theme.spacing[2],
    },
    pillRoomyWide: { maxWidth: PILL_MAX_WIDTH.roomyWide },
    pillWide: { maxWidth: PILL_MAX_WIDTH.wide },
    // The label gives up width before the mark and progress bar do, so it is what ends in "…".
    segmentLabel: { flexShrink: 1 },
    segmentSuffix: { flexShrink: 0 },
    // Trims the ring's halo so the circle you can see is the box, like the dot's box is the dot.
    ringMark: {
      margin: -STATUS_RING_HALO_INSET,
    },
    dotNeedsInput: statusDot("needs_input"),
    dotNeedsCommand: statusDot("needs_command"),
    dotFailed: statusDot("failed"),
    dotAttention: statusDot("attention"),
    dotDone: statusDot("done"),
    progress: {
      flexDirection: "row",
      width: 40,
      height: 4,
      borderRadius: theme.borderRadius.full,
      overflow: "hidden",
      backgroundColor: theme.colors.border,
    },
    progressWide: {
      flexDirection: "row",
      alignSelf: "stretch",
      height: 6,
      borderRadius: theme.borderRadius.full,
      overflow: "hidden",
      backgroundColor: theme.colors.border,
    },
    progressFill: {
      height: "100%",
      backgroundColor: theme.colors.statusDotRunning,
    },
    stripe: { flex: 1, backgroundColor: theme.colors.statusDotRunning },
    stripeFaint: { flex: 1, backgroundColor: theme.colors.statusDotRunning, opacity: 0.35 },
  };
});
