/**
 * The photo editor's state and geometry, free of React and Skia so it can be tested alone.
 *
 * Every crop rectangle and mark lives in "shown" pixels: the photo's own pixels after the
 * editor's quarter turns. Turning the photo maps the crop and the marks along with it, so what
 * the user drew stays on the thing they drew it on.
 */

export type Rotation = 0 | 90 | 180 | 270;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Mark =
  | {
      kind: "pen";
      color: string;
      width: number;
      points: Point[];
      /** Line width at each point, from Apple Pencil pressure; absent for a finger. */
      widths?: number[];
    }
  | { kind: "arrow"; color: string; width: number; from: Point; to: Point }
  | { kind: "box"; color: string; width: number; rect: Rect }
  | {
      kind: "text";
      color: string;
      text: string;
      center: Point;
      /** Font size in shown pixels. */
      size: number;
      /** Measured text width divided by font size, so a pinch can scale the box without a font. */
      widthPerSize: number;
    }
  | {
      /** A numbered circle; its note goes into the message, not onto the photo. */
      kind: "pin";
      color: string;
      number: number;
      at: Point;
      /** Circle radius in shown pixels. */
      radius: number;
      note: string;
    }
  | {
      /** A loop around an area sent again as a full-resolution crop. */
      kind: "closeup";
      color: string;
      number: number;
      width: number;
      points: Point[];
      /** Radius of its number badge in shown pixels. */
      radius: number;
    };

export type TextMark = Extract<Mark, { kind: "text" }>;
export type PinMark = Extract<Mark, { kind: "pin" }>;
export type CloseUpMark = Extract<Mark, { kind: "closeup" }>;

export interface PhotoEdit {
  rotation: Rotation;
  /** Null keeps the whole photo. */
  crop: Rect | null;
  marks: Mark[];
}

export type PhotoEditorTool =
  | "crop"
  | "pen"
  | "arrow"
  | "box"
  | "text"
  | "pin"
  | "stamp"
  | "closeup";

export const PHOTO_EDITOR_COLORS = ["#ffffff", "#ef4444", "#facc15", "#22c55e", "#3b82f6"] as const;
export const DEFAULT_DRAW_COLOR = "#ef4444";
export const DEFAULT_TEXT_COLOR = "#ffffff";
export const DEFAULT_CLOSEUP_COLOR = "#facc15";

/** The colour a tool starts with: white notes, yellow close-up loops, red for the rest. */
export function defaultToolColor(tool: PhotoEditorTool | null): string {
  if (tool === "text") return DEFAULT_TEXT_COLOR;
  if (tool === "closeup") return DEFAULT_CLOSEUP_COLOR;
  return DEFAULT_DRAW_COLOR;
}
/** Drawn line width and new text size, in screen points at the zoom the mark is made at. */
export const STROKE_SCREEN_WIDTH = 4;
export const TEXT_SCREEN_SIZE = 24;
const TEXT_MIN_SCREEN_SIZE = 10;
const TEXT_MAX_SCREEN_SIZE = 160;
/** Smallest crop side, in screen points. */
export const CROP_MIN_SCREEN_SIDE = 40;
/** Pin and close-up number circle radius, in screen points at the zoom it is dropped at. */
export const PIN_SCREEN_RADIUS = 13;
/** A close-up loop narrower and shorter than this on screen is a slip and is dropped. */
export const CLOSEUP_MIN_SCREEN_SIDE = 24;

export const EMPTY_EDIT: PhotoEdit = { rotation: 0, crop: null, marks: [] };

export function isEdited(edit: PhotoEdit): boolean {
  return edit.rotation !== 0 || edit.crop !== null || edit.marks.length > 0;
}

export function shownSize(image: Size, rotation: Rotation): Size {
  return rotation % 180 === 0 ? image : { width: image.height, height: image.width };
}

export function fullRect(size: Size): Rect {
  return { x: 0, y: 0, width: size.width, height: size.height };
}

/** A crop that keeps the whole photo is no crop. */
export function normalizeCrop(crop: Rect | null, shown: Size): Rect | null {
  if (!crop) return null;
  const covers =
    crop.x <= 0.5 &&
    crop.y <= 0.5 &&
    crop.x + crop.width >= shown.width - 0.5 &&
    crop.y + crop.height >= shown.height - 0.5;
  return covers ? null : crop;
}

/** The part of the photo the result keeps, in shown pixels. */
export function keptRect(edit: PhotoEdit, image: Size): Rect {
  return edit.crop ?? fullRect(shownSize(image, edit.rotation));
}

// ---------------------------------------------------------------------------------------------
// Quarter turns

/** Turning clockwise moves a shown point (x, y) of a `size` photo to (height - y, x). */
function turnPoint(point: Point, size: Size): Point {
  return { x: size.height - point.y, y: point.x };
}

function turnRect(rect: Rect, size: Size): Rect {
  return {
    x: size.height - (rect.y + rect.height),
    y: rect.x,
    width: rect.height,
    height: rect.width,
  };
}

function turnMark(mark: Mark, size: Size): Mark {
  switch (mark.kind) {
    case "pen":
      return { ...mark, points: mark.points.map((point) => turnPoint(point, size)) };
    case "arrow":
      return { ...mark, from: turnPoint(mark.from, size), to: turnPoint(mark.to, size) };
    case "box":
      return { ...mark, rect: turnRect(mark.rect, size) };
    case "text":
      return { ...mark, center: turnPoint(mark.center, size) };
    case "pin":
      return { ...mark, at: turnPoint(mark.at, size) };
    case "closeup":
      return { ...mark, points: mark.points.map((point) => turnPoint(point, size)) };
  }
}

/** Turns the photo a quarter clockwise, with its crop and marks. */
export function rotateEdit(edit: PhotoEdit, image: Size): PhotoEdit {
  const size = shownSize(image, edit.rotation);
  return {
    rotation: ((edit.rotation + 90) % 360) as Rotation,
    crop: edit.crop ? turnRect(edit.crop, size) : null,
    marks: edit.marks.map((mark) => turnMark(mark, size)),
  };
}

/**
 * Row-major 3x3 matrix that draws the stored photo (`image` pixels, upright as decoded) into
 * shown pixels for `rotation`. Matches `rotateEdit`'s clockwise turn.
 */
export function imageToShownMatrix(image: Size, rotation: Rotation): number[] {
  switch (rotation) {
    case 0:
      return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    case 90:
      return [0, -1, image.height, 1, 0, 0, 0, 0, 1];
    case 180:
      return [-1, 0, image.width, 0, -1, image.height, 0, 0, 1];
    case 270:
      return [0, 1, 0, -1, 0, image.width, 0, 0, 1];
  }
}

export function applyMatrix(matrix: readonly number[], point: Point): Point {
  return {
    x: matrix[0] * point.x + matrix[1] * point.y + matrix[2],
    y: matrix[3] * point.x + matrix[4] * point.y + matrix[5],
  };
}

// ---------------------------------------------------------------------------------------------
// Viewport: where the shown photo sits on screen

export interface Viewport {
  /** The shown-pixel rectangle on screen: the whole photo while cropping, else the crop. */
  view: Rect;
  /** Screen points per shown pixel. */
  scale: number;
  /** Screen position of the view's top-left corner. */
  origin: Point;
}

export function fitViewport(input: {
  area: Size;
  shown: Size;
  crop: Rect | null;
  cropping: boolean;
  padding: number;
}): Viewport {
  const view = input.cropping || !input.crop ? fullRect(input.shown) : input.crop;
  const room = {
    width: Math.max(1, input.area.width - input.padding * 2),
    height: Math.max(1, input.area.height - input.padding * 2),
  };
  const scale = Math.min(room.width / view.width, room.height / view.height);
  return {
    view,
    scale,
    origin: {
      x: (input.area.width - view.width * scale) / 2,
      y: (input.area.height - view.height * scale) / 2,
    },
  };
}

export function toScreen(point: Point, viewport: Viewport): Point {
  return {
    x: viewport.origin.x + (point.x - viewport.view.x) * viewport.scale,
    y: viewport.origin.y + (point.y - viewport.view.y) * viewport.scale,
  };
}

export function toShown(point: Point, viewport: Viewport): Point {
  return {
    x: viewport.view.x + (point.x - viewport.origin.x) / viewport.scale,
    y: viewport.view.y + (point.y - viewport.origin.y) / viewport.scale,
  };
}

/** Row-major 3x3 matrix from shown pixels to screen points. */
export function viewportMatrix(viewport: Viewport): number[] {
  const { scale, origin, view } = viewport;
  return [scale, 0, origin.x - view.x * scale, 0, scale, origin.y - view.y * scale, 0, 0, 1];
}

// ---------------------------------------------------------------------------------------------
// Zoom: once the Apple Pencil draws, fingers move and zoom the photo

/** Screen = fitted screen * scale + offset. */
export interface ViewZoom {
  scale: number;
  offset: Point;
}

export const NO_ZOOM: ViewZoom = { scale: 1, offset: { x: 0, y: 0 } };
export const MAX_ZOOM = 8;
/** Room between a pin and its note box, and between either and the canvas edge. */
const NOTE_GAP = 8;

export function zoomViewport(base: Viewport, zoom: ViewZoom): Viewport {
  return {
    view: base.view,
    scale: base.scale * zoom.scale,
    origin: {
      x: base.origin.x * zoom.scale + zoom.offset.x,
      y: base.origin.y * zoom.scale + zoom.offset.y,
    },
  };
}

/**
 * The canvas size the photo is fitted to. A container may give up its own height for the keyboard,
 * as the control board's chat half does. While the keyboard of one of the editor's boxes is up
 * (`holding`), a canvas that only got shorter keeps the size it had, so the photo is not fitted
 * again and slides instead (`slideIntoView`). Another width is a new layout, such as a turned tablet.
 */
export function heldArea(input: {
  held: Size | null;
  measured: Size | null;
  holding: boolean;
}): Size | null {
  const { held, measured, holding } = input;
  if (!holding || !held || !measured) return measured;
  return measured.width === held.width && measured.height < held.height ? held : measured;
}

/** Slides the photo up until a mark sits inside the `height` the keyboard leaves free. */
export function slideIntoView(
  viewport: Viewport,
  mark: { at: Point; radius: number },
  height: number,
): Viewport {
  const bottom = toScreen(mark.at, viewport).y + mark.radius * viewport.scale + NOTE_GAP;
  if (bottom <= height) return viewport;
  const { x, y } = viewport.origin;
  return { ...viewport, origin: { x, y: y - (bottom - height) } };
}

/**
 * Where a pin's note box goes inside the free part of the canvas: under a pin in the upper half,
 * over one in the lower half, so the box covers neither its own pin nor the tools.
 */
export function noteBoxPosition(input: {
  mark: { at: Point; radius: number };
  viewport: Viewport;
  room: Size;
  boxWidth: number;
}): { left: number; top: number } | { left: number; bottom: number } {
  const { mark, viewport, room, boxWidth } = input;
  const at = toScreen(mark.at, viewport);
  const clear = mark.radius * viewport.scale + NOTE_GAP;
  const left = clamp(at.x - boxWidth / 2, NOTE_GAP, room.width - boxWidth - NOTE_GAP);
  return at.y <= room.height / 2
    ? { left, top: Math.max(NOTE_GAP, at.y + clear) }
    : { left, bottom: Math.max(NOTE_GAP, room.height - at.y + clear) };
}

/**
 * Zoom after a pinch that started at `startFocal` with `start` and now spreads by `pinchScale`
 * around `focal`: the photo point first under the fingers stays under them.
 */
export function pinchZoom(input: {
  start: ViewZoom;
  startFocal: Point;
  focal: Point;
  pinchScale: number;
}): ViewZoom {
  const { start, startFocal, focal } = input;
  const scale = clamp(start.scale * input.pinchScale, 1, MAX_ZOOM);
  const ratio = scale / start.scale;
  return {
    scale,
    offset: {
      x: focal.x - (startFocal.x - start.offset.x) * ratio,
      y: focal.y - (startFocal.y - start.offset.y) * ratio,
    },
  };
}

/** Keeps the zoomed photo over the middle of the canvas; unzoomed, it sits where it fits. */
export function clampZoom(zoom: ViewZoom, base: Viewport, area: Size): ViewZoom {
  if (zoom.scale <= 1) return NO_ZOOM;
  const axis = (origin: number, length: number, center: number, offset: number) =>
    clamp(offset, center - (origin + length) * zoom.scale, center - origin * zoom.scale);
  return {
    scale: zoom.scale,
    offset: {
      x: axis(base.origin.x, base.view.width * base.scale, area.width / 2, zoom.offset.x),
      y: axis(base.origin.y, base.view.height * base.scale, area.height / 2, zoom.offset.y),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Crop frame

export type CropCorner = "topLeft" | "topRight" | "bottomLeft" | "bottomRight";
export type CropTarget = CropCorner | "inside";

const CORNERS: CropCorner[] = ["topLeft", "topRight", "bottomLeft", "bottomRight"];

function cornerPoint(rect: Rect, corner: CropCorner): Point {
  const right = corner === "topRight" || corner === "bottomRight";
  const bottom = corner === "bottomLeft" || corner === "bottomRight";
  return { x: rect.x + (right ? rect.width : 0), y: rect.y + (bottom ? rect.height : 0) };
}

/** What a touch at `screen` grabs: the nearest corner handle in reach, else the inside. */
export function hitCrop(input: {
  screen: Point;
  crop: Rect;
  viewport: Viewport;
  reach: number;
}): CropTarget | null {
  let best: { corner: CropCorner; distance: number } | null = null;
  for (const corner of CORNERS) {
    const point = toScreen(cornerPoint(input.crop, corner), input.viewport);
    const distance = Math.hypot(point.x - input.screen.x, point.y - input.screen.y);
    if (distance <= input.reach && (!best || distance < best.distance)) {
      best = { corner, distance };
    }
  }
  if (best) return best.corner;
  const shown = toShown(input.screen, input.viewport);
  const { crop } = input;
  const inside =
    shown.x >= crop.x &&
    shown.x <= crop.x + crop.width &&
    shown.y >= crop.y &&
    shown.y <= crop.y + crop.height;
  return inside ? "inside" : null;
}

/** Moves one corner of `crop` to `point`, kept inside the photo and at least `minSide` across. */
export function dragCropCorner(input: {
  crop: Rect;
  corner: CropCorner;
  point: Point;
  shown: Size;
  minSide: number;
}): Rect {
  const { crop, corner, shown } = input;
  const minSide = Math.min(input.minSide, shown.width, shown.height);
  let left = crop.x;
  let top = crop.y;
  let right = crop.x + crop.width;
  let bottom = crop.y + crop.height;
  if (corner === "topLeft" || corner === "bottomLeft") {
    left = clamp(input.point.x, 0, right - minSide);
  } else {
    right = clamp(input.point.x, left + minSide, shown.width);
  }
  if (corner === "topLeft" || corner === "topRight") {
    top = clamp(input.point.y, 0, bottom - minSide);
  } else {
    bottom = clamp(input.point.y, top + minSide, shown.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Slides the whole crop by `delta`, kept inside the photo. */
export function moveCrop(crop: Rect, delta: Point, shown: Size): Rect {
  return {
    ...crop,
    x: clamp(crop.x + delta.x, 0, shown.width - crop.width),
    y: clamp(crop.y + delta.y, 0, shown.height - crop.height),
  };
}

// ---------------------------------------------------------------------------------------------
// Marks

export function arrowHead(from: Point, to: Point, width: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const length = width * 4.2;
  const side = (offset: number): Point => ({
    x: to.x - length * Math.cos(angle + offset),
    y: to.y - length * Math.sin(angle + offset),
  });
  return [side(0.5), side(-0.5)];
}

export function rectFromPoints(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

/** The dark strip behind a text mark, in shown pixels. */
export function textBox(mark: TextMark): Rect {
  const width = mark.widthPerSize * mark.size + mark.size * 0.9;
  const height = mark.size * 1.55;
  return {
    x: mark.center.x - width / 2,
    y: mark.center.y - height / 2,
    width,
    height,
  };
}

/** Index of the topmost text mark under `point`, or -1. */
export function hitText(marks: readonly Mark[], point: Point): number {
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    if (mark.kind !== "text") continue;
    const box = textBox(mark);
    if (
      point.x >= box.x &&
      point.x <= box.x + box.width &&
      point.y >= box.y &&
      point.y <= box.y + box.height
    ) {
      return index;
    }
  }
  return -1;
}

/** Pen width for an Apple Pencil `pressure` (0 to 1): light is thin, a firm press is thick. */
export function pressureWidth(baseWidth: number, pressure: number): number {
  return baseWidth * clamp(0.3 + pressure * 1.7, 0.3, 2.2);
}

// ---------------------------------------------------------------------------------------------
// Pins, stamps and close-ups

/** One-tap stamp words; each drops a pin whose note is the word. Keys of the i18n labels. */
export const STAMP_WORDS = ["bigger", "smaller", "remove", "align", "spacing", "colour"] as const;
export type StampWord = (typeof STAMP_WORDS)[number];

/** The number the next pin or close-up gets: one past the highest so far, from `first`. */
export function nextMarkNumber(marks: readonly Mark[], first: number): number {
  let next = first;
  for (const mark of marks) {
    if ((mark.kind === "pin" || mark.kind === "closeup") && mark.number >= next) {
      next = mark.number + 1;
    }
  }
  return next;
}

/** Index of the topmost pin under `point` (with a little slack for a fingertip), or -1. */
export function hitPin(marks: readonly Mark[], point: Point): number {
  for (let index = marks.length - 1; index >= 0; index -= 1) {
    const mark = marks[index];
    if (mark.kind !== "pin") continue;
    if (Math.hypot(point.x - mark.at.x, point.y - mark.at.y) <= mark.radius * 1.5) return index;
  }
  return -1;
}

export function boundsOf(points: readonly Point[]): Rect | null {
  const [first, ...rest] = points;
  if (!first) return null;
  let left = first.x;
  let top = first.y;
  let right = first.x;
  let bottom = first.y;
  for (const point of rest) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The shown-pixel area a close-up loop asks for: the loop's bounds with a little room around
 * them, kept inside the part of the photo the result keeps, on whole pixels. Null when the loop
 * lies outside it.
 */
export function closeUpRect(points: readonly Point[], kept: Rect): Rect | null {
  const bounds = boundsOf(points);
  if (!bounds) return null;
  const pad = Math.max(8, Math.max(bounds.width, bounds.height) * 0.08);
  const left = Math.floor(Math.max(kept.x, bounds.x - pad));
  const top = Math.floor(Math.max(kept.y, bounds.y - pad));
  const right = Math.ceil(Math.min(kept.x + kept.width, bounds.x + bounds.width + pad));
  const bottom = Math.ceil(Math.min(kept.y + kept.height, bounds.y + bounds.height + pad));
  if (right - left < 1 || bottom - top < 1) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** One numbered mark as the message lists it: a pin's note, or a close-up's line. */
export interface NumberedEntry {
  number: number;
  text: string;
}

/**
 * The numbered marks in number order: the note per pin and "Close-up of 2 (attached)" per
 * close-up. Empty when the photo has neither.
 */
export function numberedEntries(input: {
  marks: readonly Mark[];
  closeUpLine: (number: number) => string;
}): NumberedEntry[] {
  const entries: NumberedEntry[] = [];
  for (const mark of input.marks) {
    if (mark.kind === "pin") entries.push({ number: mark.number, text: mark.note.trim() });
    if (mark.kind === "closeup") {
      entries.push({ number: mark.number, text: input.closeUpLine(mark.number) });
    }
  }
  return entries.sort((a, b) => a.number - b.number);
}

/** The numbered list that goes into the message: "1: note" per entry, one per line. */
export function numberedListText(entries: readonly NumberedEntry[]): string {
  return entries.map(({ number, text }) => (text ? `${number}: ${text}` : `${number}:`)).join("\n");
}

/** Text size after a pinch, kept between readable and screen-filling at the current zoom. */
export function pinchTextSize(startSize: number, pinchScale: number, viewScale: number): number {
  return clamp(
    startSize * pinchScale,
    TEXT_MIN_SCREEN_SIZE / viewScale,
    TEXT_MAX_SCREEN_SIZE / viewScale,
  );
}

export function replaceMark(edit: PhotoEdit, index: number, mark: Mark): PhotoEdit {
  return { ...edit, marks: edit.marks.map((current, at) => (at === index ? mark : current)) };
}

// ---------------------------------------------------------------------------------------------
// Undo

export interface EditHistory {
  present: PhotoEdit;
  past: PhotoEdit[];
}

export function startHistory(): EditHistory {
  return { present: EMPTY_EDIT, past: [] };
}

/** One undoable step: the present before it goes on the undo stack. */
export function commitEdit(history: EditHistory, next: PhotoEdit): EditHistory {
  return { present: next, past: [...history.past, history.present] };
}

/** Changes the present without a new undo step (the rest of a drag that already committed). */
export function amendEdit(history: EditHistory, next: PhotoEdit): EditHistory {
  return { ...history, present: next };
}

export function undoEdit(history: EditHistory): EditHistory {
  const previous = history.past.at(-1);
  if (!previous) return history;
  return { present: previous, past: history.past.slice(0, -1) };
}

// ---------------------------------------------------------------------------------------------
// Leaving

/** What Cancel, Close or Android's Back does next. */
export type LeaveStep = "wait" | "close-text" | "close-note" | "ask" | "leave";

/** An open box closes first. With the drawing kept for later there is nothing to ask about. */
export function nextLeaveStep(input: {
  saving: boolean;
  textOpen: boolean;
  noteOpen: boolean;
  edited: boolean;
  keepsDrawing: boolean;
}): LeaveStep {
  if (input.saving) return "wait";
  if (input.textOpen) return "close-text";
  if (input.noteOpen) return "close-note";
  return input.edited && !input.keepsDrawing ? "ask" : "leave";
}

// ---------------------------------------------------------------------------------------------
// Output

/** Longest side and pixel count the saved photo may have; a bigger crop is scaled down to fit. */
export const OUTPUT_MAX_SIDE = 8192;
export const OUTPUT_MAX_PIXELS = 40_000_000;

export interface OutputPlan {
  width: number;
  height: number;
  /** Output pixels per shown pixel, at most 1. */
  scale: number;
  mimeType: "image/png" | "image/jpeg";
}

export function planOutput(kept: Size, sourceMimeType: string): OutputPlan {
  const bySide = OUTPUT_MAX_SIDE / Math.max(kept.width, kept.height);
  const byPixels = Math.sqrt(OUTPUT_MAX_PIXELS / (kept.width * kept.height));
  const scale = Math.min(1, bySide, byPixels);
  return {
    width: Math.max(1, Math.round(kept.width * scale)),
    height: Math.max(1, Math.round(kept.height * scale)),
    scale,
    // A PNG (most screenshots) stays lossless; everything else saves as one JPEG pass.
    mimeType: sourceMimeType === "image/png" ? "image/png" : "image/jpeg",
  };
}

function imageExtension(mimeType: string): string {
  return mimeType === "image/png" ? "png" : "jpg";
}

export function editedFileName(fileName: string | null | undefined, mimeType: string): string {
  const base = fileName?.replace(/\.[^./]+$/, "").trim() || "photo";
  return `${base}-edited.${imageExtension(mimeType)}`;
}

/** A close-up's file is named by its label, such as "Close-up of 2.jpg". */
export function closeUpFileName(label: string, mimeType: string): string {
  return `${label}.${imageExtension(mimeType)}`;
}
