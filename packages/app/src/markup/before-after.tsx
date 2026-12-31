import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import {
  StyleSheet as PlainStyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from "react-native";
import { Image } from "expo-image";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { scheduleOnRN } from "react-native-worklets";
import { useTranslation } from "react-i18next";
import PenLine from "lucide-react-native/icons/pen-line";
import X from "lucide-react-native/icons/x";
import { usePictureStage } from "@/components/picture-stage";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ZoomableViewport } from "@/components/zoomable-viewport";
import {
  fitContentSize,
  paneSize,
  type ViewportPanes,
  type ViewportSize,
} from "@/components/zoomable-viewport/geometry";
import { PICTURE_DOUBLE_TAP_SCALE } from "@/components/zoomable-viewport/image";
import type { ZoomedContent } from "@/components/zoomable-viewport/types";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isWeb } from "@/constants/platform";
import { useOverlayRegistration, type KeyboardInputEvent } from "@/keyboard";
import { useGlobalOverlayLayer } from "@/lib/overlay-root";
import { SPACING } from "@/styles/theme";
import { formatTimeOfDay } from "@/utils/time";
import { compareViewsFor, useCompareViewStore, type CompareView } from "./compare-view";
import type { PairPicture, PicturePair } from "./pair";

/** Where the split starts: half of each picture. */
const START_SPLIT = 0.5;
/** How far an arrow key or one screen-reader swipe moves the split. */
const SPLIT_STEP = 0.05;
const SLIDER_ACTIONS = [{ name: "increment" }, { name: "decrement" }];
const KNOB = 44;
/** What the finger can take, wider than the knob it sees. */
const KNOB_TOUCH = 64;
const LINE = 3;
const FIT = { padding: SPACING[2] };
const KEYS = ["Escape", "ArrowLeft", "ArrowRight", " "];

const PairImage = withUnistyles(Image);

type Side = "before" | "after";

/** Web: whether the keyboard is on something in `view`, which then gets Space. */
function isFocusIn(view: View | null): boolean {
  return isWeb && view instanceof HTMLElement && view.contains(document.activeElement);
}

function clampSplit(value: number): number {
  "worklet";
  return Math.min(1, Math.max(0, value));
}

function panesFor(view: CompareView, compact: boolean): ViewportPanes | undefined {
  if (view !== "both") return undefined;
  return compact ? "column" : "row";
}

/**
 * A before and its after in one frame with one zoom (docs/photo-edit.md, "Before and after").
 * Drawn inside the big view's surface, in place of the picture.
 */
export function BeforeAfterView({
  pair,
  onClose,
  onMarkUp,
}: {
  pair: PicturePair;
  onClose: () => void;
  onMarkUp: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const staged = usePictureStage() !== null;
  const chosen = useCompareViewStore((state) => state.view);
  const setView = useCompareViewStore((state) => state.setView);
  const views = useMemo(() => compareViewsFor(pair.sameShape, compact), [compact, pair.sameShape]);
  const view = views.includes(chosen) ? chosen : views[0]!;
  const [side, setSide] = useState<Side>("after");
  const flip = useCallback(
    () => setSide((current) => (current === "after" ? "before" : "after")),
    [],
  );
  const split = useSharedValue(START_SPLIT);
  const [percent, setPercent] = useState(START_SPLIT * 100);
  const moveSplit = useCallback(
    (step: number) => {
      // Read once: on native a write shows in a later read only.
      const next = clampSplit(split.value + step);
      split.value = next;
      setPercent(Math.round(next * 100));
    },
    [split],
  );

  const buttonsRef = useRef<View>(null);
  const handleKeyDown = useCallback(
    (event: KeyboardInputEvent) => {
      if (event.key === "Escape") onClose();
      // On a stage he types beside the picture, and these keys belong to his words.
      else if (staged || event.altKey || event.ctrlKey || event.metaKey) return false;
      else if (event.key === " " && isFocusIn(buttonsRef.current)) return false;
      else if (event.key === " " && view === "flip") flip();
      else if (event.key === "ArrowLeft" && view === "slide") moveSplit(-SPLIT_STEP);
      else if (event.key === "ArrowRight" && view === "slide") moveSplit(SPLIT_STEP);
      else return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [flip, moveSplit, onClose, staged, view],
  );
  const overlayHandle = useOverlayRegistration({
    keys: KEYS,
    active: true,
    layer: useGlobalOverlayLayer("modal", true),
    manageFocus: !staged,
    onKeyDown: handleKeyDown,
  });

  const labels = useMemo(
    () => ({
      before:
        pair.shotSentAt === null
          ? t("markup.before")
          : t("markup.yourShot", { time: formatTimeOfDay(new Date(pair.shotSentAt)) }),
      after: t("markup.after"),
    }),
    [pair.shotSentAt, t],
  );
  const options = useMemo(() => {
    const names = {
      slide: t("markup.compareSlide"),
      flip: t("markup.compareFlip"),
      both: t("markup.compareBoth"),
    };
    return views.map((value) => ({
      value,
      label: names[value],
      testID: `markup-compare-${value}`,
    }));
  }, [t, views]);
  return (
    <View
      ref={overlayHandle.ref}
      tabIndex={isWeb ? -1 : undefined}
      style={styles.root}
      testID="markup-before-after"
    >
      <CompareStage
        pair={pair}
        view={view}
        panes={panesFor(view, compact)}
        compact={compact}
        side={side}
        labels={labels}
        split={split}
        percent={percent}
        onFlip={flip}
        onSplit={setPercent}
        onStep={moveSplit}
      />
      <View style={styles.footer}>
        <SegmentedControl
          options={options}
          value={view}
          onValueChange={setView}
          touchLine
          testID="markup-compare-views"
        />
        <View ref={buttonsRef} style={styles.buttons}>
          <Button leftIcon={X} onPress={onClose} testID="markup-before-after-close">
            {t("common.actions.close")}
          </Button>
          {onMarkUp ? (
            <Button
              variant="default"
              leftIcon={PenLine}
              onPress={onMarkUp}
              testID="markup-before-after-mark-up"
            >
              {t("markup.markUp")}
            </Button>
          ) : null}
        </View>
      </View>
    </View>
  );
}

interface CompareStageProps {
  pair: PicturePair;
  view: CompareView;
  panes: ViewportPanes | undefined;
  compact: boolean;
  side: Side;
  labels: Record<Side, string>;
  split: { value: number };
  percent: number;
  onFlip: () => void;
  onSplit: (percent: number) => void;
  onStep: (step: number) => void;
}

/** Every way to look is the same two layers, so a switch never loads a picture again. */
function CompareStage({
  pair,
  view,
  panes,
  compact,
  side,
  labels,
  split,
  percent,
  onFlip,
  onSplit,
  onStep,
}: CompareStageProps): ReactElement {
  const [stage, setStage] = useState<ViewportSize | null>(null);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setStage({ width, height });
  }, []);
  const width = stage?.width ?? 0;
  const pane = useMemo(() => (stage ? paneSize(stage, panes) : null), [panes, stage]);
  /** What both pictures are laid out in: their shape, or room for each whole. */
  const frame = pair.sameShape ? pair.after.size : pane;
  const slides = view === "slide";
  const paneWidth = pane?.width ?? 0;
  // The before lies over the after and ends at the split, or fills its pane.
  const beforeWidth = useAnimatedStyle(
    () => ({ width: slides ? split.value * width : paneWidth }),
    [paneWidth, slides, split, width],
  );
  const shown = (picture: Side) => view !== "flip" || side === picture;

  const renderPair = (zoomed: ZoomedContent) => {
    if (!frame || !pane) return null;
    return (
      <>
        <View
          style={[
            fixed.layer,
            pane,
            panes === "row" && { left: pane.width },
            panes === "column" && { top: pane.height },
            !shown("after") && fixed.hidden,
          ]}
          testID="markup-compare-after"
        >
          {zoomed(<PairPictureView picture={pair.after} frame={frame} fill={pair.sameShape} />)}
        </View>
        <Animated.View
          style={[
            fixed.layer,
            { height: pane.height },
            beforeWidth,
            !shown("before") && fixed.hidden,
          ]}
          testID="markup-compare-before"
        >
          <View style={pane}>
            {zoomed(<PairPictureView picture={pair.before} frame={frame} fill={pair.sameShape} />)}
          </View>
        </Animated.View>
      </>
    );
  };

  return (
    <>
      {panes === "column" ? null : (
        <CompareLabels
          view={view}
          side={side}
          labels={labels}
          split={split}
          width={width}
          onFlip={onFlip}
        />
      )}
      <View style={styles.stage} onLayout={handleLayout} testID="markup-before-after-stage">
        {frame ? (
          <ZoomableViewport
            contentSize={frame}
            fit={FIT}
            minScale={1}
            doubleTapScale={PICTURE_DOUBLE_TAP_SCALE}
            onPress={view === "flip" ? onFlip : undefined}
            panes={panes}
            // Fingers zoom there, and the buttons would lie over the picture.
            controls={compact ? "none" : "always"}
            testID="markup-compare"
            wheelActivation="always"
          >
            {renderPair}
          </ZoomableViewport>
        ) : null}
        {panes && pane ? (
          <View
            pointerEvents="none"
            style={[
              styles.paneLine,
              panes === "row"
                ? { left: pane.width, width: 1, height: pane.height }
                : { top: pane.height, height: 1, width: pane.width },
            ]}
          />
        ) : null}
        {panes === "column" && pane ? (
          <>
            <Text style={styles.paneLabel}>{labels.before}</Text>
            <Text style={[styles.paneLabel, { top: pane.height + SPACING[2] }]}>
              {labels.after}
            </Text>
          </>
        ) : null}
        {slides && stage ? (
          <SplitHandle
            width={width}
            split={split}
            percent={percent}
            onSplit={onSplit}
            onStep={onStep}
          />
        ) : null}
      </View>
    </>
  );
}

/** The two names over the pictures, each cut where its picture ends. */
function CompareLabels({
  view,
  side,
  labels,
  split,
  width,
  onFlip,
}: Pick<CompareStageProps, "view" | "side" | "labels" | "split" | "onFlip"> & {
  width: number;
}): ReactElement {
  const { t } = useTranslation();
  const slides = view === "slide";
  // The labels meet at the split, so they stay beside the pictures on a wide screen too.
  const beforeLabelWidth = useAnimatedStyle(
    () => ({ width: (slides ? split.value : 0.5) * width }),
    [slides, split, width],
  );
  const afterLabelLeft = useAnimatedStyle(
    () => ({ left: (slides ? split.value : 0.5) * width }),
    [slides, split, width],
  );
  // Flip names both, so one sees that there is another one to tap to.
  const dimmed = (picture: Side) => view === "flip" && side !== picture;
  return (
    <View style={styles.header} accessible={false}>
      <Animated.View
        style={[
          fixed.labelClip,
          fixed.labelBefore,
          view === "both" && fixed.labelPane,
          beforeLabelWidth,
          dimmed("before") && fixed.dimmed,
        ]}
      >
        <Text numberOfLines={1} style={styles.label}>
          {labels.before}
        </Text>
      </Animated.View>
      <Animated.View
        style={[
          fixed.labelClip,
          fixed.labelAfter,
          view === "both" && fixed.labelPane,
          afterLabelLeft,
          dimmed("after") && fixed.dimmed,
        ]}
      >
        <Text numberOfLines={1} style={styles.label}>
          {labels.after}
        </Text>
      </Animated.View>
      {view === "flip" ? (
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={labels[side]}
          accessibilityHint={t("markup.flipHint")}
          onPress={onFlip}
          style={styles.flipLabel}
          testID="markup-compare-flip-label"
        />
      ) : null}
    </View>
  );
}

/** One picture, whole and in the middle of the shared frame. */
function PairPictureView({
  picture,
  frame,
  fill,
}: {
  picture: PairPicture;
  frame: ViewportSize;
  /** The frame has the picture's shape: a pixel of rounding must not shift it from the other. */
  fill: boolean;
}): ReactElement {
  const source = useMemo(() => ({ uri: picture.url }), [picture.url]);
  const style = useMemo((): ViewStyle => {
    if (fill) return FULL;
    const box = fitContentSize(picture.size, frame);
    return {
      width: `${(box.width / frame.width) * 100}%`,
      height: `${(box.height / frame.height) * 100}%`,
    };
  }, [fill, frame, picture.size]);
  return (
    <View style={styles.frame}>
      {/* The box has the picture's shape already. "fill" keeps the detail for zooming in: with
          "contain", Android decodes only as many pixels as the box has. */}
      <View style={style}>
        <PairImage
          draggable={false}
          transition={null}
          contentFit="fill"
          source={source}
          style={styles.image}
        />
      </View>
    </View>
  );
}

/**
 * The line between the two and its knob. They sit over the zoom, not in it, so the knob keeps its
 * size and stays on the screen however far you zoom in. The knob is at the bottom, where a thumb
 * reaches it and where it hides the least.
 */
function SplitHandle({
  width,
  split,
  percent,
  onSplit,
  onStep,
}: Pick<CompareStageProps, "split" | "percent" | "onSplit" | "onStep"> & {
  width: number;
}): ReactElement {
  const { t } = useTranslation();
  /** The split when the finger went down, less where the finger was, in parts of the width. */
  const start = useSharedValue(0);
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(0)
        .onBegin((event) => {
          // From where the finger went down: `translationX` leaves out the way before the pan began.
          start.value = split.value - event.absoluteX / width;
        })
        .onUpdate((event) => {
          split.value = clampSplit(start.value + event.absoluteX / width);
        })
        .onFinalize(() => {
          scheduleOnRN(onSplit, Math.round(split.value * 100));
        }),
    [onSplit, split, start, width],
  );
  const lineStyle = useAnimatedStyle(
    () => ({ transform: [{ translateX: split.value * width - LINE / 2 }] }),
    [split, width],
  );
  const knobStyle = useAnimatedStyle(() => {
    const reach = KNOB_TOUCH / 2;
    const x = Math.min(width - reach, Math.max(reach, split.value * width));
    return { transform: [{ translateX: x - reach }] };
  }, [split, width]);
  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      onStep(event.nativeEvent.actionName === "increment" ? SPLIT_STEP : -SPLIT_STEP);
    },
    [onStep],
  );
  return (
    <>
      <Animated.View pointerEvents="none" style={[fixed.line, lineStyle]} />
      <GestureDetector gesture={gesture}>
        <Animated.View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={t("markup.compareSlider")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          accessibilityActions={SLIDER_ACTIONS}
          onAccessibilityAction={handleAccessibilityAction}
          style={[fixed.knobTouch, knobStyle]}
          testID="markup-compare-handle"
        >
          <View style={styles.knob}>
            <Text style={styles.knobText}>⇄</Text>
          </View>
        </Animated.View>
      </GestureDetector>
    </>
  );
}

const FULL: ViewStyle = { width: "100%", height: "100%" };

/** What goes on an `Animated.View`, which must not carry themed styles (docs/unistyles.md). */
const fixed = PlainStyleSheet.create({
  /** Cuts a label off where its side ends, instead of squeezing it. */
  labelClip: {
    position: "absolute",
    top: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
  },
  labelBefore: { left: 0, justifyContent: "flex-end" },
  labelAfter: { right: 0 },
  labelPane: { justifyContent: "center" },
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    overflow: "hidden",
  },
  hidden: { opacity: 0 },
  line: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: LINE,
    backgroundColor: "#fff",
    // A dark edge keeps the split visible on a white screenshot.
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "rgba(0,0,0,0.4)",
  },
  knobTouch: {
    position: "absolute",
    bottom: 0,
    left: 0,
    width: KNOB_TOUCH,
    height: KNOB_TOUCH,
    alignItems: "center",
    justifyContent: "center",
    ...(isWeb ? { cursor: "ew-resize" as ViewStyle["cursor"], userSelect: "none" as const } : {}),
  },
  dimmed: { opacity: 0.45 },
});

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1 },
  header: {
    height: 40,
    marginTop: SPACING[2],
    overflow: "hidden",
  },
  label: {
    flexShrink: 0,
    color: "#fff",
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    paddingHorizontal: SPACING[3],
  },
  flipLabel: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  stage: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
  frame: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  image: { width: "100%", height: "100%" },
  paneLine: {
    position: "absolute",
    top: 0,
    left: 0,
    backgroundColor: "rgba(255,255,255,0.35)",
  },
  paneLabel: {
    position: "absolute",
    top: SPACING[2],
    left: SPACING[2],
    pointerEvents: "none",
    color: "#fff",
    backgroundColor: "rgba(0,0,0,0.75)",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    paddingHorizontal: SPACING[2],
    paddingVertical: SPACING[1],
    borderRadius: theme.borderRadius.md,
    overflow: "hidden",
  },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.4)",
    alignItems: "center",
    justifyContent: "center",
  },
  knobText: {
    color: "#000",
    fontSize: 18,
    fontWeight: theme.fontWeight.semibold,
  },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACING[3],
    paddingHorizontal: SPACING[3],
    paddingVertical: SPACING[3],
  },
  buttons: {
    flexDirection: "row",
    gap: SPACING[3],
  },
}));
