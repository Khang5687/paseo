import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ActivityIndicator, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector, PointerType } from "react-native-gesture-handler";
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
import MapPinIcon from "lucide-react-native/icons/map-pin";
import StampIcon from "lucide-react-native/icons/stamp";
import ScanSearchIcon from "lucide-react-native/icons/scan-search";
import Undo2Icon from "lucide-react-native/icons/undo-2";
import RotateCwIcon from "lucide-react-native/icons/rotate-cw";
import type { AttachmentMetadata } from "@/attachments/types";
import { deleteAttachments, persistAttachmentFromBytes } from "@/attachments/service";
import { pathToFileUri } from "@/attachments/utils";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { useAndroidBackPress } from "@/components/ui/isolated-bottom-sheet-modal/back-press";
import { Modal } from "@/components/ui/modal";
import { KeyboardReservation, KeyboardTranslateView } from "@/keyboard/shift";
import { useViewportSnapshot } from "@/shell-layout";
import { WindowSafeArea } from "@/window-layout";
import {
  CLOSEUP_MIN_SCREEN_SIDE,
  CROP_MIN_SCREEN_SIDE,
  DEFAULT_DRAW_COLOR,
  NO_ZOOM,
  PHOTO_EDITOR_COLORS,
  PIN_SCREEN_RADIUS,
  STAMP_WORDS,
  STROKE_SCREEN_WIDTH,
  TEXT_SCREEN_SIZE,
  amendEdit,
  boundsOf,
  clampZoom,
  closeUpFileName,
  closeUpRect,
  commitEdit,
  defaultToolColor,
  dragCropCorner,
  editedFileName,
  fitViewport,
  fullRect,
  heldArea,
  hitCrop,
  hitPin,
  hitText,
  isEdited,
  keptRect,
  moveCrop,
  nextLeaveStep,
  nextMarkNumber,
  normalizeCrop,
  numberedEntries,
  pinchTextSize,
  pinchZoom,
  pressureWidth,
  rectFromPoints,
  replaceMark,
  rotateEdit,
  shownSize,
  slideIntoView,
  startHistory,
  toScreen,
  toShown,
  undoEdit,
  viewportMatrix,
  zoomViewport,
  type CropTarget,
  type EditHistory,
  type Mark,
  type PhotoEdit,
  type PhotoEditorTool,
  type PinMark,
  type Point,
  type Rect,
  type Size,
  type StampWord,
  type TextMark,
  type Viewport,
  type ViewZoom,
} from "./model";
import {
  measureTextWidthPerSize,
  paintPhoto,
  renderCloseUp,
  renderEditedPhoto,
} from "./paint.native";
import { PencilDoubleTap } from "./pencil-double-tap";
import { PinLayer, type NoteDraft } from "./pin-layer.native";
import { usePointDictation } from "./point-dictation";
import { useBoxKeyboard } from "./use-box-keyboard";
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
const PHOTO_EDGE_COLOR = "rgba(128,128,128,0.45)";
const TOOLS: PhotoEditorTool[] = ["crop", "pen", "arrow", "box", "text", "pin", "stamp", "closeup"];
/** Hold the Pencil (or a finger, before the Pencil drew) this long and still to talk. */
const HOLD_TO_TALK_MS = 500;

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
  | { kind: "text"; markIndex: number; startCenter: Point; start: Point }
  | { kind: "move"; startZoom: ViewZoom; start: Point };

type PinchState =
  | { kind: "text"; markIndex: number; startSize: number }
  | { kind: "zoom"; start: ViewZoom; focal: Point };

/** Which touch a gesture came from: the Apple Pencil (with its pressure) or a finger. */
interface Pointer {
  stylus: boolean;
  /** 0 to 1; null for a finger. */
  pressure: number | null;
}

function pointerOf(event: {
  pointerType: PointerType;
  stylusData?: { pressure: number } | undefined;
}): Pointer {
  const stylus = event.pointerType === PointerType.STYLUS;
  return { stylus, pressure: stylus && event.stylusData ? event.stylusData.pressure : null };
}

/** A drawn mark after the pointer reached `at`; null when the move adds nothing. */
function extendDrawnMark(input: {
  mark: Mark;
  at: Point;
  /** Where the drag began, in shown pixels. */
  start: Point;
  viewScale: number;
  pressure: number | null;
}): Mark | null {
  const { mark, at } = input;
  switch (mark.kind) {
    case "pen":
    case "closeup": {
      const last = mark.points.at(-1);
      // Skip points closer than a screen point to the last one: they add nothing visible.
      if (last && Math.hypot(at.x - last.x, at.y - last.y) * input.viewScale < 1) return null;
      const next = { ...mark, points: [...mark.points, at] };
      if (next.kind === "pen" && next.widths) {
        const width =
          input.pressure === null ? next.width : pressureWidth(next.width, input.pressure);
        next.widths = [...next.widths, width];
      }
      return next;
    }
    case "arrow":
      return { ...mark, to: at };
    case "box":
      return { ...mark, rect: rectFromPoints(input.start, at) };
    default:
      return null;
  }
}

function isInside(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  );
}

function PhotoEditorScreen({
  metadata,
  title,
  presentation = "modal",
  cancelLabel,
  doneLabel,
  extraAction,
  firstNumber,
  dictation,
  keptDrawing,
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
  // From when this photo opened: the owner of a page may already point at the next one.
  const [drawingStore] = useState(keptDrawing);
  const [history, setHistory] = useState<EditHistory>(() => drawingStore?.read() ?? startHistory());
  /**
   * The newest edits, ahead of the render. The Pencil sends points faster than React draws, and one
   * tap can save a note and drop a pin, so an edit built on the rendered history would undo the one
   * before it. Every edit reads this and goes through `writeHistory`.
   */
  const historyRef = useRef(history);
  const writeHistory = useCallback((next: EditHistory) => {
    historyRef.current = next;
    setHistory(next);
  }, []);
  const [tool, setTool] = useState<PhotoEditorTool | null>(null);
  const [color, setColor] = useState<string>(DEFAULT_DRAW_COLOR);
  const [selectedText, setSelectedText] = useState<number | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null);
  const [stampWord, setStampWord] = useState<StampWord | null>(null);
  const [zoom, setZoom] = useState<ViewZoom>(NO_ZOOM);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [measuredArea, setMeasuredArea] = useState<Size | null>(null);
  /** The part of the canvas above the keyboard; all of it while the keyboard is down. */
  const [room, setRoom] = useState<Size | null>(null);
  const { holding, onGaveUpFocus } = useBoxKeyboard(openBox(noteDraft, textDraft));
  /** What the photo is fitted to; typing never changes it. */
  const [area, setArea] = useState<Size | null>(null);
  const nextArea = heldArea({ held: area, measured: measuredArea, holding });
  if (nextArea !== area) setArea(nextArea);

  const edit = history.present;
  const cropping = tool === "crop";
  const shown = useMemo(
    () => (imageSize ? shownSize(imageSize, edit.rotation) : null),
    [edit.rotation, imageSize],
  );
  /** Where the photo fits unzoomed; fingers zoom from here once the Pencil drew. */
  const baseViewport = useMemo<Viewport | null>(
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
  const noted = noteDraft ? edit.marks[noteDraft.index] : null;
  const viewport = useMemo<Viewport | null>(() => {
    if (!baseViewport || cropping) return baseViewport;
    const zoomed = zoomViewport(baseViewport, zoom);
    return noted?.kind === "pin" && room ? slideIntoView(zoomed, noted, room.height) : zoomed;
  }, [baseViewport, cropping, noted, room, zoom]);
  const colorLabels = useMemo(
    () => COLOR_KEYS.map((key) => t(`composer.photoEditor.colors.${key}`)),
    [t],
  );

  // Gesture callbacks are built once; they read the latest render through this ref.
  const live = useRef({
    tool,
    color,
    viewport,
    baseViewport,
    area,
    shown,
    selectedText,
    zoom,
    stampWord,
    firstNumber,
    noteDraft,
    textDraft,
  });
  live.current = {
    tool,
    color,
    viewport,
    baseViewport,
    area,
    shown,
    selectedText,
    zoom,
    stampWord,
    firstNumber,
    noteDraft,
    textDraft,
  };
  const drag = useRef<DragState | null>(null);
  const pinch = useRef<PinchState | null>(null);
  /**
   * Set by the first Apple Pencil touch: from then on the Pencil marks and fingers only move and
   * zoom the photo, as in Notes. A phone, or an iPad used by finger alone, never sets it.
   */
  const pencilDrew = useRef(false);

  /** False for a finger once the Pencil drew: that touch moves the photo instead of marking. */
  const marksWith = useCallback((pointer: Pointer) => {
    if (pointer.stylus) pencilDrew.current = true;
    return pointer.stylus || !pencilDrew.current;
  }, []);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => setMeasuredArea(sizeAfter(event.nativeEvent.layout)),
    [],
  );
  const handleRoomLayout = useCallback(
    (event: LayoutChangeEvent) => setRoom(sizeAfter(event.nativeEvent.layout)),
    [],
  );

  // ---------------------------------------------------------------------------------------------
  // Drags: draw, move the crop, move a note

  const beginDrag = useCallback(
    (start: Point, pointer: Pointer) => {
      const {
        tool: currentTool,
        color: currentColor,
        viewport: vp,
        shown: s,
        zoom: currentZoom,
        firstNumber: first,
      } = live.current;
      if (!vp || !s || pinch.current) return;
      const h = historyRef.current;
      const present = h.present;
      if (!marksWith(pointer) && currentTool !== "crop") {
        drag.current = { kind: "move", startZoom: currentZoom, start };
        return;
      }
      if (currentTool === "crop") {
        const crop = present.crop ?? fullRect(s);
        const target = hitCrop({ screen: start, crop, viewport: vp, reach: CROP_HANDLE_REACH });
        if (!target) return;
        drag.current = { kind: "crop", target, startCrop: crop, start };
        writeHistory(commitEdit(h, present));
        return;
      }
      const at = toShown(start, vp);
      if (currentTool === "text") {
        const index = hitText(present.marks, at);
        const mark = present.marks[index];
        if (mark?.kind !== "text") return;
        drag.current = { kind: "text", markIndex: index, startCenter: mark.center, start };
        setSelectedText(index);
        writeHistory(commitEdit(h, present));
        return;
      }
      const width = STROKE_SCREEN_WIDTH / vp.scale;
      let mark: Mark;
      if (currentTool === "pen") {
        mark = { kind: "pen", color: currentColor, width, points: [at] };
        if (pointer.pressure !== null) mark.widths = [pressureWidth(width, pointer.pressure)];
      } else if (currentTool === "arrow") {
        mark = { kind: "arrow", color: currentColor, width, from: at, to: at };
      } else if (currentTool === "box") {
        mark = { kind: "box", color: currentColor, width, rect: rectFromPoints(at, at) };
      } else if (currentTool === "closeup") {
        mark = {
          kind: "closeup",
          color: currentColor,
          number: nextMarkNumber(present.marks, first),
          width,
          points: [at],
          radius: PIN_SCREEN_RADIUS / vp.scale,
        };
      } else {
        return;
      }
      drag.current = { kind: "draw", markIndex: present.marks.length, start };
      writeHistory(commitEdit(h, { ...present, marks: [...present.marks, mark] }));
    },
    [marksWith, writeHistory],
  );

  const updateDrag = useCallback(
    (point: Point, pointer: Pointer) => {
      const current = drag.current;
      const { viewport: vp, shown: s, baseViewport: base, area: a } = live.current;
      if (!current || !vp || !s || pinch.current) return;
      if (current.kind === "move") {
        if (!base || !a) return;
        const { startZoom } = current;
        const offset = {
          x: startZoom.offset.x + point.x - current.start.x,
          y: startZoom.offset.y + point.y - current.start.y,
        };
        setZoom(clampZoom({ scale: startZoom.scale, offset }, base, a));
        return;
      }
      const h = historyRef.current;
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
        writeHistory(amendEdit(h, { ...present, crop }));
        return;
      }
      const mark = present.marks[current.markIndex];
      if (!mark) return;
      if (current.kind === "text") {
        if (mark.kind !== "text") return;
        const center = { x: current.startCenter.x + delta.x, y: current.startCenter.y + delta.y };
        writeHistory(amendEdit(h, replaceMark(present, current.markIndex, { ...mark, center })));
        return;
      }
      const next = extendDrawnMark({
        mark,
        at: toShown(point, vp),
        start: toShown(current.start, vp),
        viewScale: vp.scale,
        pressure: pointer.pressure,
      });
      if (next) writeHistory(amendEdit(h, replaceMark(present, current.markIndex, next)));
    },
    [writeHistory],
  );

  const endDrag = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.kind === "move") return;
    const scale = live.current.viewport?.scale ?? 1;
    const h = historyRef.current;
    // A grab that moved nothing leaves no undo step.
    if (h.present === h.past.at(-1)) {
      writeHistory(undoEdit(h));
      return;
    }
    const mark = current.kind === "draw" ? h.present.marks[current.markIndex] : null;
    if (mark?.kind !== "closeup") return;
    // A loop too small to frame anything was a slip of the hand.
    const bounds = boundsOf(mark.points);
    const tiny = !bounds || Math.max(bounds.width, bounds.height) * scale < CLOSEUP_MIN_SCREEN_SIDE;
    if (tiny) writeHistory(undoEdit(h));
  }, [writeHistory]);

  // ---------------------------------------------------------------------------------------------
  // Notes

  const openTextDraft = useCallback((screen: Point | null) => {
    const { viewport: vp } = live.current;
    if (!vp) return;
    const h = historyRef.current;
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

  // ---------------------------------------------------------------------------------------------
  // Pins and stamps

  /** Drops the next numbered pin at `at` and returns its index; null outside the photo. */
  const dropPin = useCallback(
    (at: Point, note: string): number | null => {
      const { viewport: vp, color: currentColor, firstNumber: first } = live.current;
      if (!vp || !isInside(at, vp.view)) return null;
      const h = historyRef.current;
      const present = h.present;
      const pin: PinMark = {
        kind: "pin",
        color: currentColor,
        number: nextMarkNumber(present.marks, first),
        at,
        radius: PIN_SCREEN_RADIUS / vp.scale,
        note,
      };
      writeHistory(commitEdit(h, { ...present, marks: [...present.marks, pin] }));
      return present.marks.length;
    },
    [writeHistory],
  );

  const handlePinTap = useCallback(
    (at: Point) => {
      const marks = historyRef.current.present.marks;
      const index = hitPin(marks, at);
      const existing = marks[index];
      if (existing?.kind === "pin") {
        setNoteDraft({ index, value: existing.note, fresh: false });
        return;
      }
      const dropped = dropPin(at, "");
      if (dropped !== null) setNoteDraft({ index: dropped, value: "", fresh: true });
    },
    [dropPin],
  );

  const handleStampTap = useCallback(
    (at: Point) => {
      const word = live.current.stampWord;
      if (!word) return;
      if (dropPin(at, t(`composer.photoEditor.stamps.${word}`)) !== null) setStampWord(null);
    },
    [dropPin, t],
  );

  const handleNoteChange = useCallback((value: string) => {
    setNoteDraft((draft) => (draft ? { ...draft, value } : draft));
  }, []);

  /**
   * Saves and closes the open note box; with `index`, only when that pin's box is the open one.
   * True when it closed one.
   */
  const finishNoteDraft = useCallback(
    (index?: number) => {
      const draft = live.current.noteDraft;
      // A box that lost focus after the next pin's box opened has nothing left to save.
      if (!draft || (index !== undefined && draft.index !== index)) return false;
      live.current.noteDraft = null;
      setNoteDraft((current) => (current?.index === draft.index ? null : current));
      const note = draft.value.trim();
      const h = historyRef.current;
      const mark = h.present.marks[draft.index];
      if (mark?.kind !== "pin" || mark.note === note) return true;
      const next = replaceMark(h.present, draft.index, { ...mark, note });
      // A new pin and its first note are one undo step.
      writeHistory(draft.fresh ? amendEdit(h, next) : commitEdit(h, next));
      return true;
    },
    [writeHistory],
  );

  const finishTextDraft = useCallback(() => {
    const { textDraft: draft, viewport: vp, color: textColor } = live.current;
    if (!draft || !vp) return;
    // The box also loses focus when it goes; by then there is nothing left to save.
    live.current.textDraft = null;
    setTextDraft(null);
    const text = draft.value.trim();
    const h = historyRef.current;
    const present = h.present;
    if (draft.index !== null) {
      const mark = present.marks[draft.index];
      if (mark?.kind !== "text" || mark.text === text) return;
      if (text.length === 0) {
        setSelectedText(null);
        writeHistory(
          commitEdit(h, {
            ...present,
            marks: present.marks.filter((_, at) => at !== draft.index),
          }),
        );
        return;
      }
      const next: TextMark = { ...mark, text, widthPerSize: measureTextWidthPerSize(text) };
      writeHistory(commitEdit(h, replaceMark(present, draft.index, next)));
      return;
    }
    if (text.length === 0) return;
    const mark: TextMark = {
      kind: "text",
      color: textColor,
      text,
      center: draft.at,
      size: TEXT_SCREEN_SIZE / vp.scale,
      widthPerSize: measureTextWidthPerSize(text),
    };
    setSelectedText(present.marks.length);
    writeHistory(commitEdit(h, { ...present, marks: [...present.marks, mark] }));
  }, [writeHistory]);

  // A box that was submitted, or lost the focus to another input.
  const handleNoteDone = useCallback(
    (index: number) => {
      if (finishNoteDraft(index)) onGaveUpFocus();
    },
    [finishNoteDraft, onGaveUpFocus],
  );
  const handleTextDone = useCallback(() => {
    if (live.current.textDraft) onGaveUpFocus();
    finishTextDraft();
  }, [finishTextDraft, onGaveUpFocus]);

  /** Saves what is typed in an open box before anything else changes the photo or ends the edit. */
  const finishDrafts = useCallback(() => {
    finishNoteDraft();
    finishTextDraft();
  }, [finishNoteDraft, finishTextDraft]);

  const handleTap = useCallback(
    (screen: Point, pointer: Pointer) => {
      const typed = Boolean(live.current.textDraft?.value.trim());
      // A tap away from an open box saves it, as the keyboard stays up otherwise.
      finishDrafts();
      // With words in the text box the tap only closes it; an empty box moves to the tap.
      if (typed) return;
      const { tool: currentTool, viewport: vp } = live.current;
      if (!vp || !marksWith(pointer)) return;
      if (currentTool === "text") openTextDraft(screen);
      if (currentTool === "pin") handlePinTap(toShown(screen, vp));
      if (currentTool === "stamp") handleStampTap(toShown(screen, vp));
    },
    [finishDrafts, handlePinTap, handleStampTap, marksWith, openTextDraft],
  );

  // ---------------------------------------------------------------------------------------------
  // Talk while you point: hold still, a pin drops and the mic listens until you lift

  const setPinNote = useCallback(
    (index: number, words: string) => {
      const h = historyRef.current;
      const mark = h.present.marks[index];
      if (mark?.kind !== "pin") return;
      const note = mark.note ? `${mark.note} ${words}` : words;
      writeHistory(amendEdit(h, replaceMark(h.present, index, { ...mark, note })));
    },
    [writeHistory],
  );

  const openEmptyNote = useCallback((index: number) => {
    setNoteDraft({ index, value: "", fresh: true });
  }, []);

  const talk = usePointDictation({ dictation, onWords: setPinNote, onFailed: openEmptyNote });
  const { start: startTalking, stop: stopTalking } = talk;

  const handleHold = useCallback(
    (screen: Point, pointer: Pointer) => {
      const { tool: currentTool, viewport: vp } = live.current;
      if (!vp || currentTool === "crop" || !marksWith(pointer)) return;
      finishDrafts();
      const index = dropPin(toShown(screen, vp), "");
      if (index === null) return;
      void (async () => {
        if (!(await startTalking(index))) openEmptyNote(index);
      })();
    },
    [dropPin, finishDrafts, marksWith, openEmptyNote, startTalking],
  );

  const handleTextChange = useCallback((value: string) => {
    setTextDraft((draft) => (draft ? { ...draft, value } : draft));
  }, []);

  // ---------------------------------------------------------------------------------------------
  // Pinch: resize a note

  const beginPinch = useCallback(
    (focal: Point) => {
      const {
        viewport: vp,
        selectedText: selected,
        tool: currentTool,
        zoom: currentZoom,
      } = live.current;
      if (!vp || currentTool === "crop") return;
      const h = historyRef.current;
      const marks = h.present.marks;
      const under = hitText(marks, toShown(focal, vp));
      // Once the Pencil drew, two fingers zoom the photo unless they pinch a note in the Text tool.
      if (pencilDrew.current && !(currentTool === "text" && under >= 0)) {
        drag.current = null;
        pinch.current = { kind: "zoom", start: currentZoom, focal };
        return;
      }
      const lastText = marks.findLastIndex((mark) => mark.kind === "text");
      const index = under >= 0 ? under : (selected ?? lastText);
      const mark = marks[index];
      if (mark?.kind !== "text") return;
      // A second finger turns a note's move into a resize; the move's step is reused.
      const fromDrag = drag.current?.kind === "text";
      drag.current = null;
      pinch.current = { kind: "text", markIndex: index, startSize: mark.size };
      setSelectedText(index);
      if (!fromDrag) writeHistory(commitEdit(h, h.present));
    },
    [writeHistory],
  );

  const updatePinch = useCallback(
    (scale: number, focal: Point) => {
      const current = pinch.current;
      const { viewport: vp, baseViewport: base, area: a } = live.current;
      if (!current || !vp) return;
      if (current.kind === "zoom") {
        if (!base || !a) return;
        const next = pinchZoom({
          start: current.start,
          startFocal: current.focal,
          focal,
          pinchScale: scale,
        });
        setZoom(clampZoom(next, base, a));
        return;
      }
      const h = historyRef.current;
      const mark = h.present.marks[current.markIndex];
      if (mark?.kind !== "text") return;
      const size = pinchTextSize(current.startSize, scale, vp.scale);
      writeHistory(amendEdit(h, replaceMark(h.present, current.markIndex, { ...mark, size })));
    },
    [writeHistory],
  );

  const endPinch = useCallback(() => {
    const current = pinch.current;
    if (!current) return;
    pinch.current = null;
    if (current.kind === "zoom") return;
    const h = historyRef.current;
    if (h.present === h.past.at(-1)) writeHistory(undoEdit(h));
  }, [writeHistory]);

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .runOnJS(true)
      .minDistance(4)
      // The pan starts after the finger moved a few points; step back to where it touched down.
      .onStart((event) =>
        beginDrag(
          { x: event.x - event.translationX, y: event.y - event.translationY },
          pointerOf(event),
        ),
      )
      .onUpdate((event) => updateDrag({ x: event.x, y: event.y }, pointerOf(event)))
      .onFinalize(endDrag);
    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDistance(10)
      .maxDuration(HOLD_TO_TALK_MS - 50)
      .onEnd((event, success) => {
        if (success) handleTap({ x: event.x, y: event.y }, pointerOf(event));
      });
    const hold = Gesture.LongPress()
      .runOnJS(true)
      .minDuration(HOLD_TO_TALK_MS)
      .maxDistance(10)
      .onStart((event) => handleHold({ x: event.x, y: event.y }, pointerOf(event)))
      .onFinalize(stopTalking);
    const resize = Gesture.Pinch()
      .runOnJS(true)
      .onStart((event) => beginPinch({ x: event.focalX, y: event.focalY }))
      .onUpdate((event) => updatePinch(event.scale, { x: event.focalX, y: event.focalY }))
      .onFinalize(endPinch);
    return Gesture.Simultaneous(Gesture.Race(pan, hold, tap), resize);
  }, [
    beginDrag,
    beginPinch,
    endDrag,
    endPinch,
    handleHold,
    handleTap,
    stopTalking,
    updateDrag,
    updatePinch,
  ]);

  // ---------------------------------------------------------------------------------------------
  // Toolbar actions

  const selectTool = useCallback(
    (next: PhotoEditorTool) => {
      const writing = live.current.textDraft !== null;
      finishDrafts();
      if (tool === "crop" && next !== "crop" && shown) {
        // Leaving the crop: a frame left around the whole photo is no crop.
        const h = historyRef.current;
        writeHistory(amendEdit(h, { ...h.present, crop: normalizeCrop(h.present.crop, shown) }));
      }
      setTool(next);
      setStampWord(null);
      if (defaultToolColor(next) !== defaultToolColor(tool)) setColor(defaultToolColor(next));
      // Text tapped again with its box open closes the box.
      if (next === "text" && !writing) openTextDraft(null);
    },
    [finishDrafts, openTextDraft, shown, tool, writeHistory],
  );

  const handleRotate = useCallback(() => {
    if (!imageSize) return;
    setZoom(NO_ZOOM);
    const h = historyRef.current;
    writeHistory(commitEdit(h, rotateEdit(h.present, imageSize)));
  }, [imageSize, writeHistory]);

  const handleColor = useCallback(
    (next: string) => {
      setColor(next);
      if (tool !== "text" || selectedText === null) return;
      const h = historyRef.current;
      const mark = h.present.marks[selectedText];
      if (mark?.kind !== "text" || mark.color === next) return;
      writeHistory(commitEdit(h, replaceMark(h.present, selectedText, { ...mark, color: next })));
    },
    [selectedText, tool, writeHistory],
  );

  const handleUndo = useCallback(() => {
    writeHistory(undoEdit(historyRef.current));
    setSelectedText(null);
    setNoteDraft(null);
  }, [writeHistory]);

  const inline = presentation === "inline";
  const handleCancel = useCallback(() => {
    const step = nextLeaveStep({
      saving,
      textOpen: textDraft !== null,
      noteOpen: noteDraft !== null,
      edited: isEdited(history.present),
      keepsDrawing: drawingStore !== undefined,
    });
    if (step === "close-text") finishTextDraft();
    else if (step === "close-note") finishNoteDraft();
    else if (step === "ask") setConfirmingDiscard(true);
    else if (step === "leave") onCancel();
  }, [
    finishNoteDraft,
    finishTextDraft,
    drawingStore,
    history.present,
    noteDraft,
    onCancel,
    saving,
    textDraft,
  ]);
  // A modal gets Android's Back by itself.
  useAndroidBackPress(inline, handleCancel);

  // Close and Back are not the only ways out: another chat, another screen or a new picture can
  // take the editor away, with a box still open.
  const keepDrawing = useRef(() => {});
  keepDrawing.current = () => {
    if (!drawingStore) return;
    finishDrafts();
    const h = historyRef.current;
    const crop = shown ? normalizeCrop(h.present.crop, shown) : h.present.crop;
    drawingStore.keep(amendEdit(h, { ...h.present, crop }));
  };
  useEffect(() => () => keepDrawing.current(), []);

  const handleDone = useCallback(() => {
    if (!image || saving) return;
    finishDrafts();
    const { present } = historyRef.current;
    const finalEdit: PhotoEdit = shown
      ? { ...present, crop: normalizeCrop(present.crop, shown) }
      : present;
    if (!isEdited(finalEdit)) {
      onCancel();
      return;
    }
    setSaving(true);
    // Let the spinner draw before the render holds the JS thread.
    requestAnimationFrame(() => {
      void (async () => {
        const stored: AttachmentMetadata[] = [];
        try {
          const rendered = renderEditedPhoto({
            image,
            edit: finalEdit,
            sourceMimeType: metadata.mimeType,
          });
          const savedPhoto = await persistAttachmentFromBytes({
            bytes: rendered.bytes,
            mimeType: rendered.mimeType,
            fileName: editedFileName(metadata.fileName, rendered.mimeType),
          });
          stored.push(savedPhoto);
          const kept = keptRect(finalEdit, { width: image.width(), height: image.height() });
          const closeUps: AttachmentMetadata[] = [];
          for (const mark of finalEdit.marks) {
            if (mark.kind !== "closeup") continue;
            const region = closeUpRect(mark.points, kept);
            if (!region) continue;
            const closeUp = renderCloseUp({
              image,
              edit: finalEdit,
              region,
              sourceMimeType: metadata.mimeType,
            });
            const label = t("composer.photoEditor.closeUpLabel", { number: mark.number });
            const savedCloseUp = await persistAttachmentFromBytes({
              bytes: closeUp.bytes,
              mimeType: closeUp.mimeType,
              fileName: closeUpFileName(label, closeUp.mimeType),
            });
            stored.push(savedCloseUp);
            closeUps.push(savedCloseUp);
          }
          const numbered = numberedEntries({
            marks: finalEdit.marks,
            closeUpLine: (number) => t("composer.photoEditor.closeUpLine", { number }),
          });
          onSaved({
            photo: savedPhoto,
            closeUps,
            numbered,
            marked: finalEdit.marks.length > 0,
          });
        } catch (error) {
          console.error("[photo-editor] Could not save the edited photo", error);
          void deleteAttachments(stored);
          setSaving(false);
          onSaveFailed(t("composer.photoEditor.saveFailed"));
        }
      })();
    });
  }, [finishDrafts, image, metadata, onCancel, onSaveFailed, onSaved, saving, shown, t]);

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
    else paintPhotoEdge(canvas, viewport);
    return recorder.finishRecordingAsPicture();
  }, [area, cropping, edit, image, shown, viewport]);

  const insets = useSafeAreaInsets();
  const rootStyle = useMemo(
    () =>
      inline
        ? styles.root
        : [styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }],
    [inline, insets.bottom, insets.top],
  );
  // Inline, the editor ends above the window's bottom, and the keyboard fills that space first.
  const rootRef = useRef<View>(null);
  const windowHeight = useViewportSnapshot().height;
  const [bottomClearance, setBottomClearance] = useState(0);
  const measureClearance = useCallback(() => {
    if (!inline) return;
    rootRef.current?.measureInWindow((_x, y, _width, height) =>
      setBottomClearance(Math.max(0, windowHeight - insets.bottom - (y + height))),
    );
  }, [inline, insets.bottom, windowHeight]);
  const canUndo = history.past.length > 0 && !saving;
  const notePlaceholder = useCallback(
    (number: number) => t("composer.photoEditor.pinNotePlaceholder", { number }),
    [t],
  );

  const body = (
    <View ref={rootRef} style={rootStyle} onLayout={measureClearance} testID="photo-editor">
      <View style={styles.topBar}>
        <Button variant="ghost" onPress={handleCancel} testID="photo-editor-cancel">
          {cancelLabel ?? t("composer.photoEditor.cancel")}
        </Button>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.topActions}>
          {extraAction ? (
            <Button
              variant="secondary"
              size="sm"
              onPress={extraAction.onPress}
              disabled={saving}
              testID={extraAction.testID}
            >
              {extraAction.label}
            </Button>
          ) : null}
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
            disabled={!image || talk.listening !== null}
            testID="photo-editor-done"
          >
            {doneLabel ?? t("composer.photoEditor.done")}
          </Button>
        </View>
      </View>

      <View style={styles.canvasFrame} onLayout={handleLayout}>
        <GestureDetector gesture={gesture}>
          <View style={styles.canvasArea} onLayout={handleRoomLayout} collapsable={false}>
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
                  onSubmitEditing={handleTextDone}
                  onBlur={handleTextDone}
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
            {viewport && room && !cropping ? (
              <PinLayer
                marks={edit.marks}
                viewport={viewport}
                room={room}
                noteDraft={noteDraft}
                listening={talk.listening}
                volume={talk.volume}
                listeningLabel={t("composer.photoEditor.listening")}
                notePlaceholder={notePlaceholder}
                onNoteChange={handleNoteChange}
                onNoteDone={handleNoteDone}
              />
            ) : null}
          </View>
        </GestureDetector>
        <KeyboardReservation bottomClearance={bottomClearance} />
      </View>
      <PencilDoubleTap onDoubleTap={handleUndo} />

      <KeyboardTranslateView bottomClearance={bottomClearance}>
        <View style={styles.optionRow}>
          <ToolOptions
            tool={tool}
            color={color}
            stampWord={stampWord}
            onRotate={handleRotate}
            onColor={handleColor}
            onStampWord={setStampWord}
            hint={t("composer.photoEditor.pickTool")}
            rotateLabel={t("composer.photoEditor.rotate")}
            colorLabels={colorLabels}
          />
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={styles.toolRow}
          contentContainerStyle={styles.toolRowContent}
        >
          {TOOLS.map((item) => (
            <ToolButton
              key={item}
              tool={item}
              active={tool === item}
              label={t(`composer.photoEditor.tools.${item}`)}
              onSelect={selectTool}
            />
          ))}
        </ScrollView>
      </KeyboardTranslateView>

      {confirmingDiscard ? (
        <View style={styles.confirmLayer}>
          <View style={styles.confirmDim} />
          <View style={styles.confirmPanel} testID="photo-editor-discard">
            <Text style={styles.confirmTitle}>{t("composer.photoEditor.discardTitle")}</Text>
            <Button variant="destructive" onPress={onCancel} testID="photo-editor-discard-confirm">
              {t("composer.photoEditor.discard")}
            </Button>
            <Button variant="secondary" onPress={keepEditing} testID="photo-editor-keep-editing">
              {t("composer.photoEditor.keepEditing")}
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
  if (inline) return body;
  return (
    <Modal animationType="fade" statusBarTranslucent visible onRequestClose={handleCancel}>
      <WindowSafeArea>{body}</WindowSafeArea>
    </Modal>
  );
}

const COLOR_KEYS = ["white", "red", "yellow", "green", "blue"] as const;

/** Which of the editor's boxes is open. */
function openBox(note: NoteDraft | null, text: TextDraft | null): string | null {
  if (note) return `note-${note.index}`;
  return text ? "text" : null;
}

/** State update to a laid-out size that keeps the old object when nothing changed. */
function sizeAfter({ width, height }: Size): (current: Size | null) => Size {
  return (current) =>
    current && current.width === width && current.height === height ? current : { width, height };
}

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

/** A thin line where the photo ends, so a white photo or blank page shows on a white screen. */
function paintPhotoEdge(canvas: SkCanvas, viewport: Viewport): void {
  const { view } = viewport;
  const a = toScreen({ x: view.x, y: view.y }, viewport);
  const b = toScreen({ x: view.x + view.width, y: view.y + view.height }, viewport);
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeWidth(1);
  paint.setColor(Skia.Color(PHOTO_EDGE_COLOR));
  canvas.drawRect(Skia.XYWHRect(a.x, a.y, b.x - a.x, b.y - a.y), paint);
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
  pin: MapPinIcon,
  stamp: StampIcon,
  closeup: ScanSearchIcon,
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
  stampWord,
  onRotate,
  onColor,
  onStampWord,
  hint,
  rotateLabel,
  colorLabels,
}: {
  tool: PhotoEditorTool | null;
  color: string;
  stampWord: StampWord | null;
  onRotate: () => void;
  onColor: (color: string) => void;
  onStampWord: (word: StampWord) => void;
  hint: string;
  rotateLabel: string;
  colorLabels: string[];
}): ReactElement {
  if (tool === null) return <Text style={styles.hint}>{hint}</Text>;
  if (tool === "stamp") {
    return (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.stamps}
      >
        {STAMP_WORDS.map((word) => (
          <StampButton
            key={word}
            word={word}
            selected={word === stampWord}
            onSelect={onStampWord}
          />
        ))}
      </ScrollView>
    );
  }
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

function StampButton({
  word,
  selected,
  onSelect,
}: {
  word: StampWord;
  selected: boolean;
  onSelect: (word: StampWord) => void;
}): ReactElement {
  const { t } = useTranslation();
  const handlePress = useCallback(() => onSelect(word), [onSelect, word]);
  return (
    <Button
      variant={selected ? "default" : "secondary"}
      size="sm"
      onPress={handlePress}
      accessibilityState={selected ? SELECTED : UNSELECTED}
      testID={`photo-editor-stamp-${word}`}
    >
      {t(`composer.photoEditor.stamps.${word}`)}
    </Button>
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
  /** The canvas and, while the keyboard is up, the space it takes from the canvas. */
  canvasFrame: {
    flex: 1,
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
  stamps: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
  },
  toolRow: {
    flexGrow: 0,
  },
  toolRowContent: {
    flexGrow: 1,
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
