import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ActivityIndicator, Text, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  Canvas,
  ClipOp,
  FillType,
  PaintStyle,
  Picture,
  Skia,
  StrokeCap,
  type SkCanvas,
  type SkImage,
  type SkPaint,
} from "@shopify/react-native-skia";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import CropIcon from "lucide-react-native/icons/crop";
import PencilIcon from "lucide-react-native/icons/pencil";
import MoveUpRightIcon from "lucide-react-native/icons/move-up-right";
import SquareIcon from "lucide-react-native/icons/square";
import TypeIcon from "lucide-react-native/icons/type";
import Undo2Icon from "lucide-react-native/icons/undo-2";
import RotateCwIcon from "lucide-react-native/icons/rotate-cw";
import type { AttachmentMetadata } from "@/attachments/types";
import { persistAttachmentFromBytes } from "@/attachments/service";
import { pathToFileUri } from "@/attachments/utils";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { Modal } from "@/components/ui/modal";
import { WindowSafeArea } from "@/window-layout";
import {
  CROP_MIN_SCREEN_SIDE,
  DEFAULT_DRAW_COLOR,
  DEFAULT_TEXT_COLOR,
  PHOTO_EDITOR_COLORS,
  STROKE_SCREEN_WIDTH,
  TEXT_SCREEN_SIZE,
  amendEdit,
  commitEdit,
  dragCropCorner,
  editedFileName,
  fitViewport,
  fullRect,
  hitCrop,
  hitText,
  isEdited,
  moveCrop,
  normalizeCrop,
  pinchTextSize,
  rectFromPoints,
  replaceMark,
  rotateEdit,
  shownSize,
  startHistory,
  toScreen,
  toShown,
  undoEdit,
  viewportMatrix,
  type CropTarget,
  type EditHistory,
  type Mark,
  type PhotoEdit,
  type PhotoEditorTool,
  type Point,
  type Rect,
  type Size,
  type TextMark,
  type Viewport,
} from "./model";
import { measureTextWidthPerSize, paintPhoto, renderEditedPhoto } from "./paint.native";
import type { PhotoEditorProps } from "./types";

export const photoEditorAvailable = true;

/** Room around the photo inside the canvas. */
const CANVAS_PADDING = 20;
/**
 * Wider room while cropping: a corner dragged from the screen's edge starts Android's back
 * gesture, which is about 24 points wide and wider at higher gesture sensitivity.
 */
const CROP_CANVAS_PADDING = 44;
const CROP_HANDLE_REACH = 36;
const CROP_HANDLE_LENGTH = 18;
const CROP_EDGE_COLOR = "rgba(0,0,0,0.55)";
const TOOLS: PhotoEditorTool[] = ["crop", "pen", "arrow", "box", "text"];

/** Full-screen editor for one draft photo. Closed when `metadata` is null. */
export function PhotoEditor(props: PhotoEditorProps): ReactElement | null {
  if (!props.metadata) return null;
  return <PhotoEditorScreen key={props.metadata.id} {...props} metadata={props.metadata} />;
}

type LoadState = { status: "loading" } | { status: "ready"; image: SkImage } | { status: "failed" };

function useDecodedPhoto(metadata: AttachmentMetadata): LoadState {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  useEffect(() => {
    let disposed = false;
    let decoded: SkImage | null = null;
    void (async () => {
      try {
        const data = await Skia.Data.fromURI(pathToFileUri(metadata.storageKey));
        decoded = Skia.Image.MakeImageFromEncoded(data);
        if (disposed) return;
        setState(decoded ? { status: "ready", image: decoded } : { status: "failed" });
      } catch (error) {
        console.warn("[photo-editor] Could not open the photo", { id: metadata.id, error });
        if (!disposed) setState({ status: "failed" });
      }
    })();
    return () => {
      disposed = true;
      decoded?.dispose();
    };
  }, [metadata.id, metadata.storageKey]);
  return state;
}

/** Where a typed note goes: a new one at `at`, or the text mark at `index`. */
interface TextDraft {
  index: number | null;
  at: Point;
  value: string;
}

/** The drag in progress, in the coordinates it started with. */
type DragState =
  | { kind: "draw"; markIndex: number; start: Point }
  | { kind: "crop"; target: CropTarget; startCrop: Rect; start: Point }
  | { kind: "text"; markIndex: number; startCenter: Point; start: Point };

function PhotoEditorScreen({
  metadata,
  title,
  onCancel,
  onSaved,
  onSaveFailed,
}: PhotoEditorProps & { metadata: AttachmentMetadata }): ReactElement {
  const { t } = useTranslation();
  const photo = useDecodedPhoto(metadata);
  const image = photo.status === "ready" ? photo.image : null;
  const imageSize = useMemo<Size | null>(
    () => (image ? { width: image.width(), height: image.height() } : null),
    [image],
  );
  const [history, setHistory] = useState<EditHistory>(startHistory);
  const [tool, setTool] = useState<PhotoEditorTool | null>(null);
  const [color, setColor] = useState<string>(DEFAULT_DRAW_COLOR);
  const [selectedText, setSelectedText] = useState<number | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [area, setArea] = useState<Size | null>(null);

  const edit = history.present;
  const cropping = tool === "crop";
  const shown = useMemo(
    () => (imageSize ? shownSize(imageSize, edit.rotation) : null),
    [edit.rotation, imageSize],
  );
  const viewport = useMemo<Viewport | null>(
    () =>
      area && shown
        ? fitViewport({
            area,
            shown,
            crop: edit.crop,
            cropping,
            padding: cropping ? CROP_CANVAS_PADDING : CANVAS_PADDING,
          })
        : null,
    [area, shown, edit.crop, cropping],
  );
  const colorLabels = useMemo(
    () => COLOR_KEYS.map((key) => t(`composer.photoEditor.colors.${key}`)),
    [t],
  );

  // Gesture callbacks are built once; they read the latest render through this ref.
  const live = useRef({ history, tool, color, viewport, shown, selectedText });
  live.current = { history, tool, color, viewport, shown, selectedText };
  const drag = useRef<DragState | null>(null);
  const pinch = useRef<{ markIndex: number; startSize: number } | null>(null);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setArea((current) =>
      current && current.width === width && current.height === height ? current : { width, height },
    );
  }, []);

  // ---------------------------------------------------------------------------------------------
  // Drags: draw, move the crop, move a note

  const beginDrag = useCallback((start: Point) => {
    const {
      history: h,
      tool: currentTool,
      color: currentColor,
      viewport: vp,
      shown: s,
    } = live.current;
    if (!vp || !s || pinch.current) return;
    const present = h.present;
    if (currentTool === "crop") {
      const crop = present.crop ?? fullRect(s);
      const target = hitCrop({ screen: start, crop, viewport: vp, reach: CROP_HANDLE_REACH });
      if (!target) return;
      drag.current = { kind: "crop", target, startCrop: crop, start };
      setHistory(commitEdit(h, present));
      return;
    }
    const at = toShown(start, vp);
    if (currentTool === "text") {
      const index = hitText(present.marks, at);
      const mark = present.marks[index];
      if (mark?.kind !== "text") return;
      drag.current = { kind: "text", markIndex: index, startCenter: mark.center, start };
      setSelectedText(index);
      setHistory(commitEdit(h, present));
      return;
    }
    const width = STROKE_SCREEN_WIDTH / vp.scale;
    let mark: Mark;
    if (currentTool === "pen") {
      mark = { kind: "pen", color: currentColor, width, points: [at] };
    } else if (currentTool === "arrow") {
      mark = { kind: "arrow", color: currentColor, width, from: at, to: at };
    } else if (currentTool === "box") {
      mark = { kind: "box", color: currentColor, width, rect: rectFromPoints(at, at) };
    } else {
      return;
    }
    drag.current = { kind: "draw", markIndex: present.marks.length, start };
    setHistory(commitEdit(h, { ...present, marks: [...present.marks, mark] }));
  }, []);

  const updateDrag = useCallback((point: Point) => {
    const current = drag.current;
    const { history: h, viewport: vp, shown: s } = live.current;
    if (!current || !vp || !s || pinch.current) return;
    const present = h.present;
    const delta = {
      x: (point.x - current.start.x) / vp.scale,
      y: (point.y - current.start.y) / vp.scale,
    };
    if (current.kind === "crop") {
      const crop =
        current.target === "inside"
          ? moveCrop(current.startCrop, delta, s)
          : dragCropCorner({
              crop: current.startCrop,
              corner: current.target,
              point: cropCornerAfter(current.startCrop, current.target, delta),
              shown: s,
              minSide: CROP_MIN_SCREEN_SIDE / vp.scale,
            });
      setHistory(amendEdit(h, { ...present, crop }));
      return;
    }
    const mark = present.marks[current.markIndex];
    if (!mark) return;
    if (current.kind === "text") {
      if (mark.kind !== "text") return;
      const center = { x: current.startCenter.x + delta.x, y: current.startCenter.y + delta.y };
      setHistory(amendEdit(h, replaceMark(present, current.markIndex, { ...mark, center })));
      return;
    }
    const at = toShown(point, vp);
    let next: Mark;
    if (mark.kind === "pen") {
      const last = mark.points.at(-1);
      // Skip points closer than a screen point to the last one: they add nothing visible.
      if (last && Math.hypot(at.x - last.x, at.y - last.y) * vp.scale < 1) return;
      next = { ...mark, points: [...mark.points, at] };
    } else if (mark.kind === "arrow") {
      next = { ...mark, to: at };
    } else if (mark.kind === "box") {
      next = { ...mark, rect: rectFromPoints(toShown(current.start, vp), at) };
    } else {
      return;
    }
    setHistory(amendEdit(h, replaceMark(present, current.markIndex, next)));
  }, []);

  const endDrag = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    // A grab that moved nothing leaves no undo step.
    setHistory((h) => (h.present === h.past.at(-1) ? undoEdit(h) : h));
  }, []);

  // ---------------------------------------------------------------------------------------------
  // Notes

  const openTextDraft = useCallback((screen: Point | null) => {
    const { history: h, viewport: vp } = live.current;
    if (!vp) return;
    const at = screen
      ? toShown(screen, vp)
      : { x: vp.view.x + vp.view.width / 2, y: vp.view.y + vp.view.height / 2 };
    const index = screen ? hitText(h.present.marks, at) : -1;
    const existing = h.present.marks[index];
    if (existing?.kind === "text") {
      setSelectedText(index);
      setTextDraft({ index, at: existing.center, value: existing.text });
      return;
    }
    setTextDraft({ index: null, at, value: "" });
  }, []);

  const handleTap = useCallback(
    (screen: Point) => {
      if (live.current.tool === "text") openTextDraft(screen);
    },
    [openTextDraft],
  );

  const finishTextDraft = useCallback(() => {
    const draft = textDraft;
    setTextDraft(null);
    if (!draft || !viewport) return;
    const text = draft.value.trim();
    const present = history.present;
    if (draft.index !== null) {
      const mark = present.marks[draft.index];
      if (mark?.kind !== "text" || mark.text === text) return;
      if (text.length === 0) {
        setSelectedText(null);
        setHistory(
          commitEdit(history, {
            ...present,
            marks: present.marks.filter((_, at) => at !== draft.index),
          }),
        );
        return;
      }
      const next: TextMark = { ...mark, text, widthPerSize: measureTextWidthPerSize(text) };
      setHistory(commitEdit(history, replaceMark(present, draft.index, next)));
      return;
    }
    if (text.length === 0) return;
    const mark: TextMark = {
      kind: "text",
      color,
      text,
      center: draft.at,
      size: TEXT_SCREEN_SIZE / viewport.scale,
      widthPerSize: measureTextWidthPerSize(text),
    };
    setSelectedText(present.marks.length);
    setHistory(commitEdit(history, { ...present, marks: [...present.marks, mark] }));
  }, [color, history, textDraft, viewport]);

  const handleTextChange = useCallback((value: string) => {
    setTextDraft((draft) => (draft ? { ...draft, value } : draft));
  }, []);

  // ---------------------------------------------------------------------------------------------
  // Pinch: resize a note

  const beginPinch = useCallback((focal: Point) => {
    const { history: h, viewport: vp, selectedText: selected } = live.current;
    if (!vp) return;
    const marks = h.present.marks;
    const under = hitText(marks, toShown(focal, vp));
    const lastText = marks.findLastIndex((mark) => mark.kind === "text");
    const index = under >= 0 ? under : (selected ?? lastText);
    const mark = marks[index];
    if (mark?.kind !== "text") return;
    // A second finger turns a note's move into a resize; the move's step is reused.
    const fromDrag = drag.current?.kind === "text";
    drag.current = null;
    pinch.current = { markIndex: index, startSize: mark.size };
    setSelectedText(index);
    if (!fromDrag) setHistory(commitEdit(h, h.present));
  }, []);

  const updatePinch = useCallback((scale: number) => {
    const current = pinch.current;
    const { history: h, viewport: vp } = live.current;
    if (!current || !vp) return;
    const mark = h.present.marks[current.markIndex];
    if (mark?.kind !== "text") return;
    const size = pinchTextSize(current.startSize, scale, vp.scale);
    setHistory(amendEdit(h, replaceMark(h.present, current.markIndex, { ...mark, size })));
  }, []);

  const endPinch = useCallback(() => {
    if (!pinch.current) return;
    pinch.current = null;
    setHistory((h) => (h.present === h.past.at(-1) ? undoEdit(h) : h));
  }, []);

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .runOnJS(true)
      .minDistance(4)
      // The pan starts after the finger moved a few points; step back to where it touched down.
      .onStart((event) =>
        beginDrag({ x: event.x - event.translationX, y: event.y - event.translationY }),
      )
      .onUpdate((event) => updateDrag({ x: event.x, y: event.y }))
      .onFinalize(endDrag);
    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDistance(10)
      .onEnd((event, success) => {
        if (success) handleTap({ x: event.x, y: event.y });
      });
    const resize = Gesture.Pinch()
      .runOnJS(true)
      .onStart((event) => beginPinch({ x: event.focalX, y: event.focalY }))
      .onUpdate((event) => updatePinch(event.scale))
      .onFinalize(endPinch);
    return Gesture.Simultaneous(Gesture.Race(pan, tap), resize);
  }, [beginDrag, beginPinch, endDrag, endPinch, handleTap, updateDrag, updatePinch]);

  // ---------------------------------------------------------------------------------------------
  // Toolbar actions

  const selectTool = useCallback(
    (next: PhotoEditorTool) => {
      if (tool === "crop" && next !== "crop" && shown) {
        // Leaving the crop: a frame left around the whole photo is no crop.
        setHistory((h) =>
          amendEdit(h, { ...h.present, crop: normalizeCrop(h.present.crop, shown) }),
        );
      }
      setTool(next);
      if (next === "text") {
        setColor(DEFAULT_TEXT_COLOR);
        openTextDraft(null);
      } else if (tool === "text") {
        setColor(DEFAULT_DRAW_COLOR);
      }
    },
    [openTextDraft, shown, tool],
  );

  const handleRotate = useCallback(() => {
    if (!imageSize) return;
    setHistory((h) => commitEdit(h, rotateEdit(h.present, imageSize)));
  }, [imageSize]);

  const handleColor = useCallback(
    (next: string) => {
      setColor(next);
      if (tool !== "text" || selectedText === null) return;
      const mark = history.present.marks[selectedText];
      if (mark?.kind !== "text" || mark.color === next) return;
      setHistory(
        commitEdit(history, replaceMark(history.present, selectedText, { ...mark, color: next })),
      );
    },
    [history, selectedText, tool],
  );

  const handleUndo = useCallback(() => {
    setHistory(undoEdit);
    setSelectedText(null);
  }, []);

  const handleCancel = useCallback(() => {
    if (saving) return;
    if (textDraft) {
      setTextDraft(null);
      return;
    }
    if (isEdited(history.present)) {
      setConfirmingDiscard(true);
      return;
    }
    onCancel();
  }, [history.present, onCancel, saving, textDraft]);

  const handleDone = useCallback(() => {
    if (!image || saving) return;
    const finalEdit: PhotoEdit = shown
      ? { ...history.present, crop: normalizeCrop(history.present.crop, shown) }
      : history.present;
    if (!isEdited(finalEdit)) {
      onCancel();
      return;
    }
    setSaving(true);
    // Let the spinner draw before the render holds the JS thread.
    requestAnimationFrame(() => {
      void (async () => {
        try {
          const rendered = renderEditedPhoto({
            image,
            edit: finalEdit,
            sourceMimeType: metadata.mimeType,
          });
          const saved = await persistAttachmentFromBytes({
            bytes: rendered.bytes,
            mimeType: rendered.mimeType,
            fileName: editedFileName(metadata.fileName, rendered.mimeType),
          });
          onSaved(saved);
        } catch (error) {
          console.error("[photo-editor] Could not save the edited photo", error);
          setSaving(false);
          onSaveFailed(t("composer.photoEditor.saveFailed"));
        }
      })();
    });
  }, [history.present, image, metadata, onCancel, onSaveFailed, onSaved, saving, shown, t]);

  const keepEditing = useCallback(() => setConfirmingDiscard(false), []);

  // ---------------------------------------------------------------------------------------------
  // Drawing

  const picture = useMemo(() => {
    if (!image || !viewport || !area || !shown) return null;
    const recorder = Skia.PictureRecorder();
    const canvas = recorder.beginRecording(Skia.XYWHRect(0, 0, area.width, area.height));
    canvas.save();
    canvas.concat(viewportMatrix(viewport));
    const { view } = viewport;
    canvas.clipRect(Skia.XYWHRect(view.x, view.y, view.width, view.height), ClipOp.Intersect, true);
    paintPhoto({ canvas, image, edit });
    canvas.restore();
    if (cropping) paintCropFrame(canvas, edit.crop ?? fullRect(shown), viewport);
    return recorder.finishRecordingAsPicture();
  }, [area, cropping, edit, image, shown, viewport]);

  const insets = useSafeAreaInsets();
  const rootStyle = useMemo(
    () => [styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }],
    [insets.bottom, insets.top],
  );
  const canUndo = history.past.length > 0 && !saving;

  return (
    <Modal animationType="fade" statusBarTranslucent visible onRequestClose={handleCancel}>
      <WindowSafeArea>
        <View style={rootStyle} testID="photo-editor">
          <View style={styles.topBar}>
            <Button variant="ghost" onPress={handleCancel} testID="photo-editor-cancel">
              {t("composer.photoEditor.cancel")}
            </Button>
            <Text style={styles.title} numberOfLines={1}>
              {title}
            </Text>
            <View style={styles.topActions}>
              <Button
                variant="ghost"
                leftIcon={undoIcon}
                onPress={handleUndo}
                disabled={!canUndo}
                accessibilityLabel={t("composer.photoEditor.undo")}
                testID="photo-editor-undo"
              />
              <Button
                variant="default"
                size="sm"
                onPress={handleDone}
                loading={saving}
                disabled={!image}
                testID="photo-editor-done"
              >
                {t("composer.photoEditor.done")}
              </Button>
            </View>
          </View>

          <GestureDetector gesture={gesture}>
            <View style={styles.canvasArea} onLayout={handleLayout} collapsable={false}>
              {picture ? (
                <Canvas style={styles.canvas} testID="photo-editor-canvas">
                  <Picture picture={picture} />
                </Canvas>
              ) : null}
              {photo.status === "loading" ? <ActivityIndicator style={styles.centered} /> : null}
              {photo.status === "failed" ? (
                <Text style={[styles.centered, styles.message]}>
                  {t("composer.photoEditor.loadFailed")}
                </Text>
              ) : null}
              {textDraft ? (
                <View style={styles.textDraft} pointerEvents="box-none">
                  <FormTextInput
                    autoFocus
                    initialValue={textDraft.value}
                    onChangeText={handleTextChange}
                    onSubmitEditing={finishTextDraft}
                    onBlur={finishTextDraft}
                    returnKeyType="done"
                    submitBehavior="blurAndSubmit"
                    placeholder={t("composer.photoEditor.textPlaceholder")}
                    inputStyle={[
                      styles.textDraftInput,
                      { color: textDraftColor(textDraft, edit, color) },
                    ]}
                    testID="photo-editor-text-input"
                  />
                </View>
              ) : null}
            </View>
          </GestureDetector>

          <View style={styles.optionRow}>
            <ToolOptions
              tool={tool}
              color={color}
              onRotate={handleRotate}
              onColor={handleColor}
              hint={t("composer.photoEditor.pickTool")}
              rotateLabel={t("composer.photoEditor.rotate")}
              colorLabels={colorLabels}
            />
          </View>

          <View style={styles.toolRow}>
            {TOOLS.map((item) => (
              <ToolButton
                key={item}
                tool={item}
                active={tool === item}
                label={t(`composer.photoEditor.tools.${item}`)}
                onSelect={selectTool}
              />
            ))}
          </View>

          {confirmingDiscard ? (
            <View style={styles.confirmLayer}>
              <View style={styles.confirmDim} />
              <View style={styles.confirmPanel} testID="photo-editor-discard">
                <Text style={styles.confirmTitle}>{t("composer.photoEditor.discardTitle")}</Text>
                <Button
                  variant="destructive"
                  onPress={onCancel}
                  testID="photo-editor-discard-confirm"
                >
                  {t("composer.photoEditor.discard")}
                </Button>
                <Button
                  variant="secondary"
                  onPress={keepEditing}
                  testID="photo-editor-keep-editing"
                >
                  {t("composer.photoEditor.keepEditing")}
                </Button>
              </View>
            </View>
          ) : null}
        </View>
      </WindowSafeArea>
    </Modal>
  );
}

const COLOR_KEYS = ["white", "red", "yellow", "green", "blue"] as const;

function cropCornerAfter(crop: Rect, corner: Exclude<CropTarget, "inside">, delta: Point): Point {
  const right = corner === "topRight" || corner === "bottomRight";
  const bottom = corner === "bottomLeft" || corner === "bottomRight";
  return {
    x: crop.x + (right ? crop.width : 0) + delta.x,
    y: crop.y + (bottom ? crop.height : 0) + delta.y,
  };
}

function textDraftColor(draft: TextDraft, edit: PhotoEdit, color: string): string {
  const mark = draft.index === null ? null : edit.marks[draft.index];
  return mark?.kind === "text" ? mark.color : color;
}

/** The dimmed outside, the frame and its four corner handles, in screen points. */
function paintCropFrame(canvas: SkCanvas, crop: Rect, viewport: Viewport): void {
  const photo = viewport.view;
  const a = toScreen({ x: crop.x, y: crop.y }, viewport);
  const b = toScreen({ x: crop.x + crop.width, y: crop.y + crop.height }, viewport);
  const outer = toScreen({ x: photo.x, y: photo.y }, viewport);
  const outerEnd = toScreen({ x: photo.x + photo.width, y: photo.y + photo.height }, viewport);
  const dim = Skia.Path.Make();
  dim.setFillType(FillType.EvenOdd);
  dim.addRect(Skia.XYWHRect(outer.x, outer.y, outerEnd.x - outer.x, outerEnd.y - outer.y));
  dim.addRect(Skia.XYWHRect(a.x, a.y, b.x - a.x, b.y - a.y));
  const dimPaint = Skia.Paint();
  dimPaint.setColor(Skia.Color("rgba(0,0,0,0.6)"));
  canvas.drawPath(dim, dimPaint);

  // White lines over a dark edge, so the frame shows on a white photo and on a light canvas.
  const stroke = (width: number, color: string): SkPaint => {
    const paint = Skia.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(PaintStyle.Stroke);
    paint.setStrokeWidth(width);
    paint.setStrokeCap(StrokeCap.Square);
    paint.setColor(Skia.Color(color));
    return paint;
  };
  const frameRect = Skia.XYWHRect(a.x, a.y, b.x - a.x, b.y - a.y);
  canvas.drawRect(frameRect, stroke(3.5, CROP_EDGE_COLOR));
  canvas.drawRect(frameRect, stroke(1.5, "white"));

  const length = Math.min(CROP_HANDLE_LENGTH, (b.x - a.x) / 2, (b.y - a.y) / 2);
  const corners: [number, number, number, number][] = [
    [a.x, a.y, 1, 1],
    [b.x, a.y, -1, 1],
    [a.x, b.y, 1, -1],
    [b.x, b.y, -1, -1],
  ];
  const path = Skia.Path.Make();
  for (const [x, y, dx, dy] of corners) {
    path.moveTo(x + dx * length, y);
    path.lineTo(x, y);
    path.lineTo(x, y + dy * length);
  }
  canvas.drawPath(path, stroke(6, CROP_EDGE_COLOR));
  canvas.drawPath(path, stroke(4, "white"));
}

const SELECTED = { selected: true };
const UNSELECTED = { selected: false };
const undoIcon = (color: string) => <Undo2Icon color={color} size={20} />;
const rotateIcon = (color: string) => <RotateCwIcon color={color} size={16} />;

const TOOL_ICONS = {
  crop: CropIcon,
  pen: PencilIcon,
  arrow: MoveUpRightIcon,
  box: SquareIcon,
  text: TypeIcon,
} as const;

function ToolButton({
  tool,
  active,
  label,
  onSelect,
}: {
  tool: PhotoEditorTool;
  active: boolean;
  label: string;
  onSelect: (tool: PhotoEditorTool) => void;
}): ReactElement {
  const Icon = TOOL_ICONS[tool];
  const icon = useCallback((color: string) => <Icon color={color} size={20} />, [Icon]);
  const handlePress = useCallback(() => onSelect(tool), [onSelect, tool]);
  return (
    <Button
      variant={active ? "secondary" : "ghost"}
      leftIcon={icon}
      onPress={handlePress}
      style={styles.toolButton}
      textStyle={styles.toolLabel}
      accessibilityState={active ? SELECTED : UNSELECTED}
      testID={`photo-editor-tool-${tool}`}
    >
      {label}
    </Button>
  );
}

function ToolOptions({
  tool,
  color,
  onRotate,
  onColor,
  hint,
  rotateLabel,
  colorLabels,
}: {
  tool: PhotoEditorTool | null;
  color: string;
  onRotate: () => void;
  onColor: (color: string) => void;
  hint: string;
  rotateLabel: string;
  colorLabels: string[];
}): ReactElement {
  if (tool === null) return <Text style={styles.hint}>{hint}</Text>;
  if (tool === "crop") {
    return (
      <Button
        variant="secondary"
        size="sm"
        leftIcon={rotateIcon}
        onPress={onRotate}
        accessibilityLabel={rotateLabel}
        testID="photo-editor-rotate"
      >
        90°
      </Button>
    );
  }
  return (
    <View style={styles.colors}>
      {PHOTO_EDITOR_COLORS.map((swatch, index) => (
        <ColorButton
          key={swatch}
          color={swatch}
          selected={swatch === color}
          label={colorLabels[index]}
          index={index}
          onColor={onColor}
        />
      ))}
    </View>
  );
}

function ColorButton({
  color,
  selected,
  label,
  index,
  onColor,
}: {
  color: string;
  selected: boolean;
  label: string;
  index: number;
  onColor: (color: string) => void;
}): ReactElement {
  const swatch = useCallback(
    () => (
      <View
        style={[styles.swatch, selected && styles.swatchSelected, { backgroundColor: color }]}
      />
    ),
    [color, selected],
  );
  const handlePress = useCallback(() => onColor(color), [color, onColor]);
  return (
    <Button
      variant="ghost"
      leftIcon={swatch}
      onPress={handlePress}
      accessibilityLabel={label}
      accessibilityState={selected ? SELECTED : UNSELECTED}
      testID={`photo-editor-color-${index}`}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 52,
    paddingHorizontal: theme.spacing[2],
  },
  title: {
    flex: 1,
    textAlign: "center",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  topActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  canvasArea: {
    flex: 1,
    overflow: "hidden",
  },
  canvas: {
    flex: 1,
  },
  centered: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    textAlign: "center",
    textAlignVertical: "center",
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  textDraft: {
    position: "absolute",
    top: theme.spacing[3],
    left: theme.spacing[6],
    right: theme.spacing[6],
  },
  textDraftInput: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.bold,
  },
  optionRow: {
    height: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  colors: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  swatch: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
  swatchSelected: {
    borderWidth: 3,
    borderColor: theme.colors.foreground,
  },
  toolRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[2],
  },
  toolButton: {
    flexDirection: "column",
    gap: theme.spacing[1],
    minHeight: 56,
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  toolLabel: {
    fontSize: theme.fontSize.sm,
  },
  confirmLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: "flex-end",
  },
  confirmDim: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  confirmPanel: {
    gap: theme.spacing[3],
    padding: theme.spacing[4],
    paddingBottom: theme.spacing[8],
    borderTopLeftRadius: theme.borderRadius.xl,
    borderTopRightRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.surface1,
  },
  confirmTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
    marginBottom: theme.spacing[1],
  },
}));
