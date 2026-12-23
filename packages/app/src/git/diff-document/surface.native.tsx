import { Canvas, Group, Picture, type SkPicture } from "@shopify/react-native-skia";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import {
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type ViewStyle,
} from "react-native";
import Animated, {
  createAnimatedComponent,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { CodeCircleLayer } from "@/code-note/circle-layer.native";
import type { CodeBand, CodeCircle } from "@/code-note/model";
import { InlineReviewThread, type InlineReviewActions } from "@/review";
import { useKeyboardShift } from "@/keyboard/shift";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { ReviewableDiffTarget } from "@/utils/diff-layout";
import { DocumentFileHeader } from "./document-file-header";
import {
  diffInteractionWindowTop,
  diffMaterializationWindow,
  resolveVisibleFileSections,
} from "./header-layout";
import { diffGutterWidth, pickDiffLines } from "./code-note";
import { hitTestDiffBodyPoint } from "./native-hit-testing";
import { useRevealReviewEditor } from "./reveal-review-editor.native";
import { maxDiffScrollTop, retainDiffViewport, type DocumentSpan } from "./viewport";
import { HorizontalScroll } from "./horizontal-scroll.native";
import {
  horizontalOffsetForPath,
  retainHorizontalOffsetsForPaths,
  type DiffHorizontalOffsets,
} from "./horizontal-offsets";
import {
  buildDiffDocumentModel,
  captureScrollAnchor,
  resolveRelayoutScrollTop,
  resolveScrollTarget,
  retainReusableModels,
  shouldApplyRelayoutScroll,
  type DiffScrollTarget,
} from "./model";
import {
  buildNativeCanvasSlabs,
  nativeCanvasSlabsForViewport,
  nativeCanvasWindowBucket,
  nativeCanvasWindowTop,
  type NativeCanvasSlab,
} from "./native-slabs";
import {
  createNativePaints,
  recordNativeHeaderPicture,
  recordNativeSlabPictures,
  type NativePaints,
} from "./paint.native";
import {
  createNativeTextLayoutStore,
  createNativeHeaderTextLayout,
  createNativeTextMeasurer,
  disposeNativeTextLayout,
  prepareNativeTextLayout,
  type NativeTextLayout,
  type NativeHeaderTextLayout,
} from "./text.native";
import type {
  DiffDocumentModel,
  DiffFileSection,
  DiffSurfaceProps,
  DiffTypography,
  TextMeasurer,
} from "./types";

const AnimatedScrollView = createAnimatedComponent(ScrollView);
const SYSTEM_MONO = "monospace";
const CODE_LEFT_PADDING = 8;
/** Room kept between an open comment box and the keyboard or the pinned file header. */
const EDITOR_REVEAL_GAP = 8;

export function DiffSurface(props: DiffSurfaceProps) {
  const { t } = useTranslation();
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [fileWindowTop, setFileWindowTop] = useState(0);
  const rootRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const previousModelRef = useRef<ReturnType<typeof buildDiffDocumentModel> | null>(null);
  const reusableModelRef = useRef<{
    dependencies: readonly unknown[];
    models: ReturnType<typeof buildDiffDocumentModel>[];
  } | null>(null);
  const consumedFocusRef = useRef<string | null>(null);
  const externalScrollStateRef = props.scrollStateRef;
  const scrollTargetRef = useRef<DiffScrollTarget | null>(
    externalScrollStateRef && externalScrollStateRef.current.verticalOffset > 0
      ? { offset: externalScrollStateRef.current.verticalOffset }
      : null,
  );
  const releaseScrollTarget = useCallback(() => {
    scrollTargetRef.current = null;
  }, []);
  // The view stays at the top while a saved offset waits for the files above it.
  const scrollTop = useSharedValue(
    props.files.some((file) => file.isArriving)
      ? 0
      : (externalScrollStateRef?.current.verticalOffset ?? 0),
  );
  const syncScrollOffset = useCallback(
    (nextTop: number) => {
      if (externalScrollStateRef) externalScrollStateRef.current.verticalOffset = nextTop;
    },
    [externalScrollStateRef],
  );
  const syncHorizontalOffsets = useCallback(
    (nextOffsets: DiffHorizontalOffsets) => {
      if (externalScrollStateRef) externalScrollStateRef.current.horizontalOffsets = nextOffsets;
    },
    [externalScrollStateRef],
  );
  const { shift: keyboardShift } = useKeyboardShift();
  const keyboardSpacerStyle = useAnimatedStyle(
    () => ({ height: keyboardShift.value }),
    [keyboardShift],
  );
  const horizontalOffsets = useSharedValue<DiffHorizontalOffsets>(
    externalScrollStateRef?.current.horizontalOffsets ?? {},
  );
  useAnimatedReaction(
    () => horizontalOffsets.value,
    (next, previous) => {
      if (next !== previous) {
        scheduleOnRN(syncHorizontalOffsets, next);
      }
    },
    [syncHorizontalOffsets],
  );
  const family = props.displayPreferences.monoFontFamily.trim() || SYSTEM_MONO;
  const typography = useMemo<DiffTypography>(
    () => ({
      family,
      size: props.displayPreferences.codeFontSize,
      lineHeight: Math.round(props.displayPreferences.codeFontSize * 1.5),
    }),
    [family, props.displayPreferences.codeFontSize],
  );
  const measurement = useMemo<TextMeasurer>(
    () => createNativeTextMeasurer({ configuredFamily: family, fontSize: typography.size }),
    [family, typography.size],
  );
  const reviewActions = props.mode.kind === "working" ? props.mode.reviewActions : undefined;
  const model = useMemo(() => {
    const dependencies = [
      props.displayPreferences.layout,
      props.displayPreferences.wrapLines,
      viewport.width,
      typography,
      measurement,
      props.palette,
      t,
    ] as const;
    const previous = reusableModelRef.current;
    const canReuse = previous?.dependencies.every(
      (dependency, index) => dependency === dependencies[index],
    );
    const reuseFrom = canReuse ? previous?.models : undefined;
    const next = buildDiffDocumentModel({
      files: viewport.width > 0 ? props.files : [],
      hideFileHeaders: props.hideFileHeaders,
      collapsedFilePaths: props.collapsedFilePaths,
      layout: props.displayPreferences.layout,
      wrapLines: props.displayPreferences.wrapLines,
      viewportWidth: viewport.width,
      typography,
      measureText: measurement,
      palette: props.palette,
      reviewActions,
      labels: {
        arriving: t("common.loading"),
        binary: t("workspace.git.diff.binaryFile"),
        tooLarge: t("workspace.git.diff.tooLarge"),
      },
      materializationWindow: diffMaterializationWindow(fileWindowTop, viewport.height),
      materializationAnchor: previousModelRef.current
        ? captureScrollAnchor(previousModelRef.current, scrollTop.get())
        : null,
      reuseFrom,
    });
    reusableModelRef.current = {
      dependencies,
      models: retainReusableModels(reuseFrom, next),
    };
    return next;
  }, [
    measurement,
    fileWindowTop,
    scrollTop,
    props.collapsedFilePaths,
    props.displayPreferences.layout,
    props.displayPreferences.wrapLines,
    props.files,
    props.hideFileHeaders,
    props.palette,
    reviewActions,
    t,
    typography,
    viewport.width,
    viewport.height,
  ]);
  const paints = useMemo(() => createNativePaints(props.palette), [props.palette]);
  const textLayoutStore = useMemo(
    () =>
      createNativeTextLayoutStore({
        configuredFamily: family,
        fontSize: typography.size,
        lineHeight: typography.lineHeight,
        palette: props.palette,
      }),
    [family, props.palette, typography.lineHeight, typography.size],
  );
  const textLayout = useMemo(
    () =>
      prepareNativeTextLayout(
        textLayoutStore,
        model,
        diffMaterializationWindow(fileWindowTop, viewport.height),
      ),
    [model, textLayoutStore, fileWindowTop, viewport.height],
  );
  useEffect(() => () => disposeNativeTextLayout(textLayoutStore), [textLayoutStore]);
  const headerTextLayout = useMemo(
    () =>
      createNativeHeaderTextLayout({
        configuredFamily: props.headerTypography.family,
        fontSize: props.headerTypography.size,
        statFontSize: props.headerTypography.statSize,
        palette: props.palette,
      }),
    [props.headerTypography, props.palette],
  );
  const updateFileWindow = useCallback((nextTop: number) => {
    setFileWindowTop((current) => (current === nextTop ? current : nextTop));
  }, []);
  useAnimatedReaction(
    () => diffInteractionWindowTop(scrollTop.value, viewport.height),
    (windowTop, previous) => {
      if (windowTop !== previous) {
        scheduleOnRN(updateFileWindow, windowTop);
      }
    },
    [updateFileWindow, viewport.height],
  );
  const interactionFiles = useMemo(
    () =>
      resolveVisibleFileSections({
        files: model.files,
        scrollTop: fileWindowTop,
        viewportHeight: viewport.height,
        overscan: viewport.height * 2,
      }).files,
    [fileWindowTop, model.files, viewport.height],
  );

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollTop.value = event.contentOffset.y;
      scheduleOnRN(syncScrollOffset, event.contentOffset.y);
    },
    onBeginDrag: () => {
      scheduleOnRN(releaseScrollTarget);
    },
  });

  const layout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setViewport((current) => retainDiffViewport(current, { width, height }));
  }, []);
  const contentInsetBottom = props.contentInsetBottom ?? 0;
  useLayoutEffect(() => {
    const previous = previousModelRef.current;
    const target =
      scrollTargetRef.current && model.height > 0 && viewport.width > 0
        ? resolveScrollTarget(model, scrollTargetRef.current)
        : null;
    if (target) {
      const nextScrollTop = Math.min(
        target.scrollTop,
        maxDiffScrollTop(model.height, viewport.height, contentInsetBottom),
      );
      scrollTop.value = nextScrollTop;
      scrollRef.current?.scrollTo({ y: nextScrollTop, animated: false });
      syncScrollOffset(nextScrollTop);
      if (target.isSettled) scrollTargetRef.current = null;
    } else if (previous && previous !== model) {
      const nextScrollTop = resolveRelayoutScrollTop(previous, model, scrollTop.value);
      if (shouldApplyRelayoutScroll(scrollTop.value, nextScrollTop)) {
        scrollTop.value = nextScrollTop;
        scrollRef.current?.scrollTo({ y: nextScrollTop, animated: false });
        syncScrollOffset(nextScrollTop);
      }
    }
    previousModelRef.current = model;
  }, [contentInsetBottom, model, scrollTop, syncScrollOffset, viewport.height, viewport.width]);
  useLayoutEffect(() => {
    const retained = retainHorizontalOffsetsForPaths(
      horizontalOffsets.value,
      props.files.map((file) => file.path),
    );
    horizontalOffsets.value = retained;
    syncHorizontalOffsets(retained);
  }, [horizontalOffsets, props.files, syncHorizontalOffsets]);

  const mode = props.mode;
  const editing = mode.kind === "working" && Boolean(mode.reviewActions?.editor);
  const revealEditor = useRevealReviewEditor({ rootRef, scrollRef, scrollTop, editing });
  const collapsedFilePaths = props.collapsedFilePaths;
  const onToggleFile = props.onToggleFile;
  useEffect(() => {
    if (mode.kind !== "working") return;
    const focusPath = mode.focusPath;
    if (!focusPath) return;
    const requestKey = `${mode.focusRequestId ?? "initial"}:${focusPath}`;
    if (consumedFocusRef.current === requestKey) return;
    if (collapsedFilePaths.has(focusPath)) onToggleFile(focusPath);
    const file = model.files.find((entry) => entry.path === focusPath);
    if (file) {
      scrollTargetRef.current = model.files.some((entry) => entry.file.isArriving)
        ? { path: focusPath }
        : null;
      scrollTop.value = file.top;
      scrollRef.current?.scrollTo({ y: file.top, animated: false });
      syncScrollOffset(file.top);
      consumedFocusRef.current = requestKey;
      mode.onFocusConsumed?.(requestKey);
    }
  }, [collapsedFilePaths, mode, model.files, onToggleFile, scrollTop, syncScrollOffset]);
  const contentStyle = useMemo(
    () => ({
      minHeight: Math.max(model.height, viewport.height) + contentInsetBottom,
      backgroundColor: "transparent",
    }),
    [contentInsetBottom, model.height, viewport.height],
  );
  // Everything else in the scroll view is absolute, so the spacer adds scroll room only below
  // the document's full height; without the margin it hides inside `minHeight`.
  const keyboardSpacerPlace = useMemo(
    () => ({ marginTop: contentStyle.minHeight }),
    [contentStyle.minHeight],
  );
  const scroll = (
    <AnimatedScrollView
      ref={scrollRef}
      style={[StyleSheet.absoluteFill, styles.scroll]}
      contentContainerStyle={contentStyle}
      onScroll={scrollHandler}
      scrollEventThrottle={16}
      showsVerticalScrollIndicator
      testID="git-diff-scroll"
    >
      <NativeCanvasSlabLayer
        model={model}
        viewportHeight={viewport.height}
        scrollTop={scrollTop}
        textLayout={textLayout}
        paints={paints}
        horizontalOffsets={horizontalOffsets}
      />
      {interactionFiles.map((file) => (
        <NativeCanvasFileHeader
          key={`${file.path}:header`}
          file={file}
          viewportWidth={model.viewportWidth}
          scrollTop={scrollTop}
          textLayout={headerTextLayout}
          paints={paints}
          headerSurface={props.palette.headerSurface}
          headerActiveSurface={props.palette.headerActiveSurface}
          selectedPath={props.selectedPath}
          mode={props.mode}
          onToggleFile={props.onToggleFile}
          onSelectPath={props.onSelectPath}
        />
      ))}
      {interactionFiles.map((file) => (
        <NativeFileBody
          key={`${file.path}:body`}
          file={file}
          model={model}
          mode={props.mode}
          horizontalOffsets={horizontalOffsets}
        />
      ))}
      <NativeReviewOverlays model={model} mode={props.mode} onEditorPlaced={revealEditor} />
      <Animated.View pointerEvents="none" style={[keyboardSpacerPlace, keyboardSpacerStyle]} />
    </AnimatedScrollView>
  );
  return (
    <View
      ref={rootRef}
      style={[styles.root, { backgroundColor: props.palette.surface }]}
      onLayout={layout}
    >
      {props.codeNote ? (
        <DiffCodeCircle model={model} scrollTop={scrollTop} codeNote={props.codeNote}>
          {scroll}
        </DiffCodeCircle>
      ) : (
        scroll
      )}
    </View>
  );
}

function DiffCodeCircle({
  model,
  scrollTop,
  codeNote,
  children,
}: {
  model: DiffDocumentModel;
  scrollTop: SharedValue<number>;
  codeNote: CodeCircle;
  children: ReactNode;
}) {
  const readScrollTop = useCallback(() => scrollTop.get(), [scrollTop]);
  const pickLines = useCallback((band: CodeBand) => pickDiffLines(model, band), [model]);
  return (
    <CodeCircleLayer
      gutterWidth={diffGutterWidth(model)}
      scrollOffset={readScrollTop}
      pickLines={pickLines}
      onCircle={codeNote.onCircle}
      holdStroke={codeNote.open}
    >
      {children}
    </CodeCircleLayer>
  );
}

function NativeCanvasSlabLayer({
  model,
  viewportHeight,
  scrollTop,
  textLayout,
  paints,
  horizontalOffsets,
}: {
  model: DiffDocumentModel;
  viewportHeight: number;
  scrollTop: SharedValue<number>;
  textLayout: NativeTextLayout;
  paints: NativePaints;
  horizontalOffsets: SharedValue<DiffHorizontalOffsets>;
}) {
  const [windowTop, setWindowTop] = useState(0);
  const updateWindow = useCallback((nextTop: number) => {
    setWindowTop((current) => (current === nextTop ? current : nextTop));
  }, []);
  useAnimatedReaction(
    () => nativeCanvasWindowBucket(scrollTop.value, viewportHeight),
    (bucket, previous) => {
      if (bucket !== previous) {
        scheduleOnRN(updateWindow, nativeCanvasWindowTop(bucket, viewportHeight));
      }
    },
    [updateWindow, viewportHeight],
  );
  const descriptors = useMemo(
    () => buildNativeCanvasSlabs(model, viewportHeight),
    [model, viewportHeight],
  );
  const visible = useMemo(
    () => nativeCanvasSlabsForViewport(descriptors, windowTop, viewportHeight),
    [descriptors, viewportHeight, windowTop],
  );
  if (model.viewportWidth <= 0 || viewportHeight <= 0) return null;
  return visible.map((slab) => (
    <NativeCanvasSlabView
      key={slab.key}
      slab={slab}
      model={model}
      textLayout={textLayout}
      paints={paints}
      horizontalOffsets={horizontalOffsets}
    />
  ));
}

function NativeCanvasFileHeader({
  file,
  viewportWidth,
  scrollTop,
  textLayout,
  paints,
  headerSurface,
  headerActiveSurface,
  selectedPath,
  mode,
  onToggleFile,
  onSelectPath,
}: {
  file: DiffFileSection;
  viewportWidth: number;
  scrollTop: SharedValue<number>;
  textLayout: NativeHeaderTextLayout;
  paints: NativePaints;
  headerSurface: string;
  headerActiveSurface: string;
  selectedPath: DiffSurfaceProps["selectedPath"];
  mode: DiffSurfaceProps["mode"];
  onToggleFile: DiffSurfaceProps["onToggleFile"];
  onSelectPath: DiffSurfaceProps["onSelectPath"];
}) {
  const [active, setActive] = useState(false);
  const picture = useMemo(
    () => recordNativeHeaderPicture({ file, viewportWidth, textLayout, paints }),
    [file, paints, textLayout, viewportWidth],
  );
  const { top, bottom, headerHeight } = file;
  const stickyStyle = useAnimatedStyle(() => {
    const pinOffset = Math.max(0, scrollTop.value - top);
    const maximumPinOffset = Math.max(0, bottom - headerHeight - top);
    return { transform: [{ translateY: Math.min(pinOffset, maximumPinOffset) }] };
  }, [bottom, headerHeight, top, scrollTop]);
  const style = useMemo<ViewStyle>(
    () => ({
      position: "absolute",
      top: file.top,
      left: 0,
      width: viewportWidth,
      height: file.headerHeight,
      backgroundColor: active ? headerActiveSurface : headerSurface,
      zIndex: 5,
      elevation: 2,
    }),
    [active, file.headerHeight, file.top, headerActiveSurface, headerSurface, viewportWidth],
  );
  // The model gives a file no header height when the document hides its headers.
  if (headerHeight === 0) return null;
  return (
    <Animated.View style={[style, stickyStyle]}>
      <Canvas androidWarmup pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Picture picture={picture} />
      </Canvas>
      <DocumentFileHeader
        file={file}
        selectedPath={selectedPath}
        mode={mode}
        onToggleFile={onToggleFile}
        onSelectPath={onSelectPath}
        canvasRendered
        onActiveChange={setActive}
      />
    </Animated.View>
  );
}

function NativeFileBody({
  file,
  model,
  mode,
  horizontalOffsets,
}: {
  file: DiffFileSection;
  model: DiffDocumentModel;
  mode: DiffSurfaceProps["mode"];
  horizontalOffsets: SharedValue<DiffHorizontalOffsets>;
}) {
  const touchRef = useRef<{ x: number; y: number; startedAt: number; moved: boolean } | null>(null);
  const reviewActions = mode.kind === "working" ? mode.reviewActions : undefined;
  const touchStart = useCallback((event: GestureResponderEvent) => {
    touchRef.current = {
      x: event.nativeEvent.pageX,
      y: event.nativeEvent.pageY,
      startedAt: Date.now(),
      moved: false,
    };
  }, []);
  const touchMove = useCallback((event: GestureResponderEvent) => {
    const touch = touchRef.current;
    if (
      touch &&
      Math.hypot(event.nativeEvent.pageX - touch.x, event.nativeEvent.pageY - touch.y) > 10
    ) {
      touch.moved = true;
    }
  }, []);
  const touchEnd = useCallback(
    (event: GestureResponderEvent) => {
      const touch = touchRef.current;
      touchRef.current = null;
      if (!touch || touch.moved || Date.now() - touch.startedAt > 500 || !reviewActions) return;
      const hit = hitTestDiffBodyPoint({
        model,
        file,
        locationX: event.nativeEvent.locationX,
        locationY: event.nativeEvent.locationY,
        horizontalOffset: horizontalOffsetForPath(horizontalOffsets.value, file.path),
      });
      if (hit?.kind === "cell" && hit.target) reviewActions.onStartComment(hit.target);
    },
    [file, horizontalOffsets, model, reviewActions],
  );
  return (
    <View
      testID={`diff-file-${file.fileIndex}-body`}
      style={inlineUnistylesStyle<ViewStyle>({
        position: "absolute",
        top: file.bodyTop,
        left: 0,
        right: 0,
        height: file.bodyHeight,
        zIndex: 2,
      })}
      onTouchStart={touchStart}
      onTouchMove={touchMove}
      onTouchEnd={touchEnd}
    >
      {!file.isCollapsed && !model.wrapLines ? (
        <HorizontalScroll file={file} offsets={horizontalOffsets} />
      ) : null}
    </View>
  );
}

function NativeReviewOverlays({
  model,
  mode,
  onEditorPlaced,
}: {
  model: DiffDocumentModel;
  mode: DiffSurfaceProps["mode"];
  onEditorPlaced: (span: DocumentSpan) => void;
}) {
  if (mode.kind !== "working" || !mode.reviewActions) return null;
  const reviewActions = mode.reviewActions;
  return model.rows.flatMap((row) => {
    if (row.kind !== "line" || row.reviewHeight === 0) return [];
    const columnWidth = model.viewportWidth / row.cells.length;
    return row.cells.flatMap((cell, index) => {
      if (!cell?.reviewTarget) return [];
      const comments = reviewActions.commentsByTarget.get(cell.reviewTarget.key) ?? [];
      const editor = reviewActions.editor;
      const hasEditor =
        editor?.target.filePath === cell.reviewTarget.filePath &&
        editor.target.side === cell.reviewTarget.side &&
        editor.target.lineNumber === cell.reviewTarget.lineNumber;
      if (comments.length === 0 && !hasEditor) return [];
      return [
        <NativeReviewThread
          key={cell.reviewTarget.key}
          top={row.top + row.height - row.reviewHeight}
          left={index * columnWidth}
          width={columnWidth}
          height={row.reviewHeight}
          stickyHeaderHeight={model.files[row.fileIndex]?.headerHeight ?? 0}
          reviewTarget={cell.reviewTarget}
          reviewActions={reviewActions}
          pinToViewport={!model.wrapLines}
          onEditorPlaced={onEditorPlaced}
        />,
      ];
    });
  });
}

function NativeReviewThread({
  top,
  left,
  width,
  height,
  stickyHeaderHeight,
  reviewTarget,
  reviewActions,
  pinToViewport,
  onEditorPlaced,
}: {
  top: number;
  left: number;
  width: number;
  height: number;
  stickyHeaderHeight: number;
  reviewTarget: ReviewableDiffTarget;
  reviewActions: InlineReviewActions;
  pinToViewport: boolean;
  onEditorPlaced: (span: DocumentSpan) => void;
}) {
  const placeEditor = useCallback(
    (event: LayoutChangeEvent) => {
      const editor = event.nativeEvent.layout;
      // The file header stays pinned over the first lines, so the box needs its height above it.
      onEditorPlaced({
        top: top + editor.y - stickyHeaderHeight - EDITOR_REVEAL_GAP,
        bottom: top + editor.y + editor.height + EDITOR_REVEAL_GAP,
      });
    },
    [onEditorPlaced, stickyHeaderHeight, top],
  );
  return (
    <View
      style={inlineUnistylesStyle<ViewStyle>({
        position: "absolute",
        top,
        left,
        width,
        height,
        zIndex: 6,
      })}
    >
      <InlineReviewThread
        reviewTarget={reviewTarget}
        reviewActions={reviewActions}
        height={height}
        viewportWidth={width}
        pinToViewport={pinToViewport}
        onEditorLayout={placeEditor}
      />
    </View>
  );
}

function NativeCanvasSlabView({
  slab,
  model,
  textLayout,
  paints,
  horizontalOffsets,
}: {
  slab: NativeCanvasSlab;
  model: DiffDocumentModel;
  textLayout: NativeTextLayout;
  paints: NativePaints;
  horizontalOffsets: SharedValue<DiffHorizontalOffsets>;
}) {
  const file = model.files[slab.fileIndex];
  const pictures = useMemo(
    () =>
      recordNativeSlabPictures({
        model,
        fileIndex: slab.fileIndex,
        top: slab.top,
        height: slab.height,
        viewportWidth: model.viewportWidth,
        textLayout,
        paints,
      }),
    [model, paints, slab.fileIndex, slab.height, slab.top, textLayout],
  );
  const style = useMemo<ViewStyle>(
    () => ({
      position: "absolute",
      top: slab.top,
      left: 0,
      right: 0,
      height: slab.height,
      zIndex: 3,
    }),
    [slab.height, slab.top],
  );
  if (!file) return null;
  const unifiedClip = {
    x: file.gutterWidth + CODE_LEFT_PADDING,
    width: model.viewportWidth - file.gutterWidth - CODE_LEFT_PADDING,
  };
  const columnWidth = model.viewportWidth / 2;
  const splitClipWidth = columnWidth - file.gutterWidth - CODE_LEFT_PADDING;
  return (
    <View pointerEvents="none" style={style} testID={`git-diff-canvas-${slab.key}`}>
      <Canvas androidWarmup style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.fixed} />
      </Canvas>
      <NativeSlabCode
        picture={pictures.content.unified}
        path={slab.path}
        horizontalOffsets={horizontalOffsets}
        wrapLines={model.wrapLines}
        clipX={unifiedClip.x}
        clipWidth={unifiedClip.width}
        height={slab.height}
      />
      {model.layout === "split" ? (
        <>
          <NativeSlabCode
            picture={pictures.content.left}
            path={slab.path}
            horizontalOffsets={horizontalOffsets}
            wrapLines={model.wrapLines}
            clipX={file.gutterWidth + CODE_LEFT_PADDING}
            clipWidth={splitClipWidth}
            height={slab.height}
          />
          <NativeSlabCode
            picture={pictures.content.right}
            path={slab.path}
            horizontalOffsets={horizontalOffsets}
            wrapLines={model.wrapLines}
            clipX={columnWidth + file.gutterWidth + CODE_LEFT_PADDING}
            clipWidth={splitClipWidth}
            height={slab.height}
          />
        </>
      ) : null}
      <Canvas androidWarmup pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Picture picture={pictures.gutter} />
      </Canvas>
    </View>
  );
}

function NativeSlabCode({
  picture,
  path,
  horizontalOffsets,
  wrapLines,
  clipX,
  clipWidth,
  height,
}: {
  picture: SkPicture;
  path: string;
  horizontalOffsets: SharedValue<DiffHorizontalOffsets>;
  wrapLines: boolean;
  clipX: number;
  clipWidth: number;
  height: number;
}) {
  const pictureTransform = useDerivedValue(() => [
    {
      translateX: -clipX - (wrapLines ? 0 : horizontalOffsetForPath(horizontalOffsets.value, path)),
    },
  ]);
  const clipStyle = useMemo<ViewStyle>(
    () => ({
      position: "absolute",
      top: 0,
      left: clipX,
      width: clipWidth,
      height,
      overflow: "hidden",
    }),
    [clipWidth, clipX, height],
  );
  if (clipWidth <= 0 || height <= 0) return null;
  return (
    <View pointerEvents="none" style={clipStyle}>
      <Canvas androidWarmup pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Group transform={pictureTransform}>
          <Picture picture={picture} />
        </Group>
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, position: "relative", overflow: "hidden" },
  scroll: { backgroundColor: "transparent" },
});
