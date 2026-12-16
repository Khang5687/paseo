import { Platform } from "react-native";
import {
  ClipOp,
  ImageFormat,
  PaintStyle,
  Skia,
  StrokeCap,
  StrokeJoin,
  matchFont,
  type SkCanvas,
  type SkFont,
  type SkImage,
  type SkPaint,
} from "@shopify/react-native-skia";
import {
  arrowHead,
  imageToShownMatrix,
  keptRect,
  planOutput,
  textBox,
  type Mark,
  type PhotoEdit,
  type Size,
  type TextMark,
} from "./model";

/** Text is drawn with one font at this size and scaled per mark, so a pinch needs no new font. */
const BASE_FONT_SIZE = 100;
const TEXT_STRIP_COLOR = "rgba(0,0,0,0.62)";

let baseFont: SkFont | null = null;
function textFont(): SkFont {
  baseFont ??= matchFont({
    fontFamily: Platform.select({ ios: "Helvetica Neue", default: "sans-serif" }),
    fontSize: BASE_FONT_SIZE,
    fontWeight: "bold",
  });
  return baseFont;
}

/** Text width divided by font size: what a text mark stores to size its strip. */
export function measureTextWidthPerSize(text: string): number {
  return textFont().measureText(text).width / BASE_FONT_SIZE;
}

function strokePaint(color: string, width: number): SkPaint {
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeCap(StrokeCap.Round);
  paint.setStrokeJoin(StrokeJoin.Round);
  paint.setStrokeWidth(width);
  paint.setColor(Skia.Color(color));
  return paint;
}

function fillPaint(color: string): SkPaint {
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setColor(Skia.Color(color));
  return paint;
}

function paintText(canvas: SkCanvas, mark: TextMark): void {
  const box = textBox(mark);
  const radius = box.height * 0.25;
  canvas.drawRRect(
    Skia.RRectXY(Skia.XYWHRect(box.x, box.y, box.width, box.height), radius, radius),
    fillPaint(TEXT_STRIP_COLOR),
  );
  const font = textFont();
  const metrics = font.getMetrics();
  const scale = mark.size / BASE_FONT_SIZE;
  canvas.save();
  canvas.translate(mark.center.x, mark.center.y);
  canvas.scale(scale, scale);
  canvas.drawText(
    mark.text,
    (-mark.widthPerSize * BASE_FONT_SIZE) / 2,
    -(metrics.ascent + metrics.descent) / 2,
    fillPaint(mark.color),
    font,
  );
  canvas.restore();
}

export function paintMark(canvas: SkCanvas, mark: Mark): void {
  switch (mark.kind) {
    case "pen": {
      const [first, ...rest] = mark.points;
      if (!first) return;
      const path = Skia.Path.Make();
      path.moveTo(first.x, first.y);
      // A single touch still leaves a dot.
      if (rest.length === 0) path.lineTo(first.x, first.y);
      for (const point of rest) path.lineTo(point.x, point.y);
      canvas.drawPath(path, strokePaint(mark.color, mark.width));
      return;
    }
    case "arrow": {
      const [left, right] = arrowHead(mark.from, mark.to, mark.width);
      const path = Skia.Path.Make();
      path.moveTo(mark.from.x, mark.from.y);
      path.lineTo(mark.to.x, mark.to.y);
      path.moveTo(left.x, left.y);
      path.lineTo(mark.to.x, mark.to.y);
      path.lineTo(right.x, right.y);
      canvas.drawPath(path, strokePaint(mark.color, mark.width));
      return;
    }
    case "box": {
      const { rect } = mark;
      canvas.drawRRect(
        Skia.RRectXY(
          Skia.XYWHRect(rect.x, rect.y, rect.width, rect.height),
          mark.width,
          mark.width,
        ),
        strokePaint(mark.color, mark.width),
      );
      return;
    }
    case "text":
      paintText(canvas, mark);
  }
}

/** Draws the turned photo and its marks in shown pixels onto `canvas`'s current matrix. */
export function paintPhoto(input: {
  canvas: SkCanvas;
  image: SkImage;
  edit: PhotoEdit;
  marks?: readonly Mark[];
}): void {
  const { canvas, image, edit } = input;
  const size: Size = { width: image.width(), height: image.height() };
  canvas.save();
  canvas.concat(imageToShownMatrix(size, edit.rotation));
  canvas.drawImage(image, 0, 0);
  canvas.restore();
  for (const mark of input.marks ?? edit.marks) paintMark(canvas, mark);
}

export interface RenderedPhoto {
  bytes: Uint8Array;
  mimeType: "image/png" | "image/jpeg";
}

const JPEG_QUALITY = 92;

/** Renders the edit once, at the kept part's own resolution (capped by `planOutput`). */
export function renderEditedPhoto(input: {
  image: SkImage;
  edit: PhotoEdit;
  sourceMimeType: string;
}): RenderedPhoto {
  const { image, edit } = input;
  const kept = keptRect(edit, { width: image.width(), height: image.height() });
  const plan = planOutput(kept, input.sourceMimeType);
  // A CPU surface: a GPU one is capped by the device's texture size, too small for big photos.
  const surface = Skia.Surface.Make(plan.width, plan.height);
  if (!surface) throw new Error(`Could not make a ${plan.width}x${plan.height} surface`);
  const canvas = surface.getCanvas();
  canvas.scale(plan.scale, plan.scale);
  canvas.translate(-kept.x, -kept.y);
  canvas.clipRect(Skia.XYWHRect(kept.x, kept.y, kept.width, kept.height), ClipOp.Intersect, true);
  paintPhoto({ canvas, image, edit });
  surface.flush();
  const snapshot = surface.makeImageSnapshot();
  const format = plan.mimeType === "image/png" ? ImageFormat.PNG : ImageFormat.JPEG;
  const bytes = snapshot.encodeToBytes(format, JPEG_QUALITY);
  if (bytes.length === 0) throw new Error("Could not encode the edited photo");
  return { bytes, mimeType: plan.mimeType };
}
