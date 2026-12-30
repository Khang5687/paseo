import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import {
  FIT_TRANSFORM,
  doubleTapContent,
  fitContentSize,
  isActivePinchUpdate,
  isPointInsideTransformedContent,
  panePoint,
  paneSize,
  zoomContentAtPoint,
  type ViewportSize,
  type ViewportTransform,
} from "./geometry";
import { ViewportToolbar } from "./toolbar";
import type { ZoomableViewportProps } from "./types";

const DEFAULT_MAX_SCALE = 8;
const DEFAULT_MIN_SCALE = 0.25;

export function ZoomableViewport({
  contentSize,
  children,
  actions = [],
  controls = "auto",
  accessibilityLabel,
  fit,
  maxScale = DEFAULT_MAX_SCALE,
  minScale = DEFAULT_MIN_SCALE,
  onPressOutsideContent,
  onPress,
  doubleTapScale,
  panes,
  style,
  testID,
}: ZoomableViewportProps) {
  const [canvas, setCanvas] = useState<ViewportSize | null>(null);
  /** What the content is fitted in and moves in: the canvas, or one pane of it. */
  const viewport = useMemo(() => (canvas ? paneSize(canvas, panes) : null), [canvas, panes]);
  const [toolbarScale, setToolbarScale] = useState(1);
  const scale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const pinchFocalX = useSharedValue(0);
  const pinchFocalY = useSharedValue(0);
  /** The corner of the pane a pinch started in. */
  const pinchPaneX = useSharedValue(0);
  const pinchPaneY = useSharedValue(0);
  const pinchReady = useSharedValue(false);
  const pinchTouchCount = useSharedValue(0);
  const fittedContent = useMemo(
    () => (viewport ? fitContentSize(contentSize, viewport, fit) : null),
    [contentSize, fit, viewport],
  );

  const commitTransform = useCallback(
    (next: ViewportTransform) => {
      scale.value = next.scale;
      translateX.value = next.x;
      translateY.value = next.y;
      setToolbarScale(next.scale);
    },
    [scale, translateX, translateY],
  );
  const reset = useCallback(() => commitTransform(FIT_TRANSFORM), [commitTransform]);

  useEffect(() => reset(), [contentSize.height, contentSize.width, reset, viewport]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .maxPointers(1)
        .onBegin(() => {
          startX.value = translateX.value;
          startY.value = translateY.value;
        })
        .onUpdate((event) => {
          if (!fittedContent || !viewport || scale.value <= minScale) return;
          const maxX = Math.max(0, (fittedContent.width * scale.value - viewport.width) / 2);
          const maxY = Math.max(0, (fittedContent.height * scale.value - viewport.height) / 2);
          translateX.value = Math.min(maxX, Math.max(-maxX, startX.value + event.translationX));
          translateY.value = Math.min(maxY, Math.max(-maxY, startY.value + event.translationY));
        }),
    [fittedContent, minScale, scale, startX, startY, translateX, translateY, viewport],
  );

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onTouchesDown((event) => {
          pinchTouchCount.value = event.numberOfTouches;
        })
        .onTouchesUp((event) => {
          pinchTouchCount.value = event.numberOfTouches;
        })
        .onBegin((event) => {
          pinchTouchCount.value = event.numberOfPointers;
          startScale.value = scale.value;
          startX.value = translateX.value;
          startY.value = translateY.value;
          pinchReady.value = false;
        })
        .onUpdate((event) => {
          if (!fittedContent || !viewport) return;
          // Android emits one final pinch update after a finger lifts. Its focal point belongs to
          // the remaining pointer, so applying it makes the content jump as the gesture ends.
          if (!isActivePinchUpdate(pinchTouchCount.value, event.numberOfPointers)) return;
          if (!pinchReady.value) {
            const inPane = panePoint({ x: event.focalX, y: event.focalY }, viewport, panes);
            pinchFocalX.value = inPane.x;
            pinchFocalY.value = inPane.y;
            pinchPaneX.value = event.focalX - inPane.x;
            pinchPaneY.value = event.focalY - inPane.y;
            pinchReady.value = true;
          }
          const nextScale = Math.min(maxScale, Math.max(minScale, startScale.value * event.scale));
          const centerX = viewport.width / 2;
          const centerY = viewport.height / 2;
          const contentPointX = (pinchFocalX.value - centerX - startX.value) / startScale.value;
          const contentPointY = (pinchFocalY.value - centerY - startY.value) / startScale.value;
          const nextX = event.focalX - pinchPaneX.value - centerX - contentPointX * nextScale;
          const nextY = event.focalY - pinchPaneY.value - centerY - contentPointY * nextScale;
          const maxX = Math.max(0, (fittedContent.width * nextScale - viewport.width) / 2);
          const maxY = Math.max(0, (fittedContent.height * nextScale - viewport.height) / 2);
          scale.value = nextScale;
          translateX.value = Math.min(maxX, Math.max(-maxX, nextX));
          translateY.value = Math.min(maxY, Math.max(-maxY, nextY));
        })
        .onFinalize(() => {
          pinchTouchCount.value = 0;
          runOnJS(setToolbarScale)(scale.value);
        }),
    [
      fittedContent,
      maxScale,
      minScale,
      panes,
      pinchFocalX,
      pinchFocalY,
      pinchPaneX,
      pinchPaneY,
      pinchReady,
      pinchTouchCount,
      scale,
      startScale,
      startX,
      startY,
      translateX,
      translateY,
      viewport,
    ],
  );
  const doubleTapAt = useCallback(
    (x: number, y: number) => {
      if (doubleTapScale === undefined || !fittedContent || !viewport) {
        reset();
        return;
      }
      commitTransform(
        doubleTapContent({
          transform: { scale: scale.value, x: translateX.value, y: translateY.value },
          scale: doubleTapScale,
          focalPoint: panePoint({ x, y }, viewport, panes),
          fittedContent,
          viewport,
          limits: { minScale, maxScale },
        }),
      );
    },
    [
      commitTransform,
      doubleTapScale,
      fittedContent,
      maxScale,
      minScale,
      panes,
      reset,
      scale,
      translateX,
      translateY,
      viewport,
    ],
  );
  const doubleTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .onEnd((event, success) => {
          if (success) runOnJS(doubleTapAt)(event.x, event.y);
        }),
    [doubleTapAt],
  );
  const backdropTapGesture = useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(1)
        .onEnd((event, success) => {
          if (!success || !fittedContent || !viewport || !onPressOutsideContent) return;
          const isInside = isPointInsideTransformedContent({
            point: panePoint({ x: event.x, y: event.y }, viewport, panes),
            transform: { scale: scale.value, x: translateX.value, y: translateY.value },
            fittedContent,
            viewport,
          });
          if (!isInside) runOnJS(onPressOutsideContent)();
        }),
    [fittedContent, onPressOutsideContent, panes, scale, translateX, translateY, viewport],
  );
  const tapGesture = useMemo(
    () =>
      onPress
        ? Gesture.Tap().onEnd((_event, success) => {
            if (success) runOnJS(onPress)();
          })
        : Gesture.Exclusive(doubleTapGesture, backdropTapGesture),
    [backdropTapGesture, doubleTapGesture, onPress],
  );
  const transformGesture = useMemo(
    () => Gesture.Simultaneous(panGesture, pinchGesture),
    [panGesture, pinchGesture],
  );
  const gesture = useMemo(
    () => Gesture.Exclusive(transformGesture, tapGesture),
    [tapGesture, transformGesture],
  );

  const zoomFromCenter = useCallback(
    (factor: number) => {
      if (!fittedContent || !viewport) return;
      commitTransform(
        zoomContentAtPoint({
          transform: { scale: scale.value, x: translateX.value, y: translateY.value },
          scale: scale.value * factor,
          focalPoint: { x: viewport.width / 2, y: viewport.height / 2 },
          fittedContent,
          viewport,
          limits: { minScale, maxScale },
        }),
      );
    },
    [commitTransform, fittedContent, maxScale, minScale, scale, translateX, translateY, viewport],
  );
  const zoomIn = useCallback(() => zoomFromCenter(1.25), [zoomFromCenter]);
  const zoomOut = useCallback(() => zoomFromCenter(0.8), [zoomFromCenter]);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) setCanvas({ width, height });
  }, []);

  const translationStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }, { translateY: translateY.value }],
  }));
  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const frameStyle = useMemo(
    () => [
      styles.contentFrame,
      { width: fittedContent?.width ?? 0, height: fittedContent?.height ?? 0 },
      translationStyle,
    ],
    [fittedContent, translationStyle],
  );

  const frame = (content: ReactNode) => (
    <Animated.View style={frameStyle}>
      <Animated.View style={[styles.content, scaleStyle]}>{content}</Animated.View>
    </Animated.View>
  );
  const zoomed = (content: ReactNode) => <View style={styles.zoomed}>{frame(content)}</View>;

  return (
    <View onLayout={handleLayout} style={[styles.root, style]} testID={testID}>
      <GestureDetector gesture={gesture}>
        <View
          accessibilityLabel={accessibilityLabel}
          accessibilityRole={accessibilityLabel ? "image" : undefined}
          style={styles.canvas}
          testID={testID ? `${testID}-canvas` : undefined}
        >
          {fittedContent && typeof children === "function" ? children(zoomed) : null}
          {fittedContent && typeof children !== "function" ? frame(children) : null}
        </View>
      </GestureDetector>
      {controls !== "none" ? (
        <ViewportToolbar
          actions={actions}
          maxScale={maxScale}
          minScale={minScale}
          onReset={reset}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          scale={toolbarScale}
          visible
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  root: { flex: 1, minHeight: 0, overflow: "hidden", position: "relative" },
  canvas: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  zoomed: { width: "100%", height: "100%", alignItems: "center", justifyContent: "center" },
  contentFrame: { flexShrink: 0 },
  content: { width: "100%", height: "100%" },
}));
