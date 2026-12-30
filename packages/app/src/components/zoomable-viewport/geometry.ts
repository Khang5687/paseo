export interface ViewportSize {
  width: number;
  height: number;
}

export interface ViewportPoint {
  x: number;
  y: number;
}

export interface ViewportTransform {
  scale: number;
  x: number;
  y: number;
}

export interface ViewportScaleLimits {
  minScale: number;
  maxScale: number;
}

export interface ViewportFitOptions {
  padding?: number;
  maxWidth?: number;
  maxHeight?: number;
}

/** The canvas in two equal parts that show the same spot: beside or above each other. */
export type ViewportPanes = "row" | "column";

export const FIT_TRANSFORM: ViewportTransform = { scale: 1, x: 0, y: 0 };

export function isActivePinchUpdate(activeTouches: number, reportedPointers: number): boolean {
  "worklet";
  return activeTouches >= 2 && reportedPointers >= 2;
}

/** The size of one pane; the whole canvas when it is not split. */
export function paneSize(canvas: ViewportSize, panes?: ViewportPanes): ViewportSize {
  if (panes === "row") return { width: canvas.width / 2, height: canvas.height };
  if (panes === "column") return { width: canvas.width, height: canvas.height / 2 };
  return canvas;
}

/** A point on the canvas, measured from the corner of the pane it is in. */
export function panePoint(
  point: ViewportPoint,
  pane: ViewportSize,
  panes?: ViewportPanes,
): ViewportPoint {
  "worklet";
  if (panes === "row" && point.x >= pane.width) return { x: point.x - pane.width, y: point.y };
  if (panes === "column" && point.y >= pane.height) return { x: point.x, y: point.y - pane.height };
  return point;
}

export function isPointInsideTransformedContent(input: {
  point: ViewportPoint;
  transform: ViewportTransform;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
}): boolean {
  "worklet";
  const centerX = input.viewport.width / 2 + input.transform.x;
  const centerY = input.viewport.height / 2 + input.transform.y;
  const halfWidth = (input.fittedContent.width * input.transform.scale) / 2;
  const halfHeight = (input.fittedContent.height * input.transform.scale) / 2;
  return (
    input.point.x >= centerX - halfWidth &&
    input.point.x <= centerX + halfWidth &&
    input.point.y >= centerY - halfHeight &&
    input.point.y <= centerY + halfHeight
  );
}

export function fitContentSize(
  content: ViewportSize,
  viewport: ViewportSize,
  options: ViewportFitOptions = {},
): ViewportSize {
  const padding = options.padding ?? 0;
  const availableWidth = Math.max(
    0,
    Math.min(viewport.width - padding * 2, options.maxWidth ?? Number.POSITIVE_INFINITY),
  );
  const availableHeight = Math.max(
    0,
    Math.min(viewport.height - padding * 2, options.maxHeight ?? Number.POSITIVE_INFINITY),
  );
  const fitScale = Math.min(availableWidth / content.width, availableHeight / content.height);
  return {
    // A fitted edge can round past the available size after scaling.
    width: Math.min(availableWidth, content.width * fitScale),
    height: Math.min(availableHeight, content.height * fitScale),
  };
}

function clampScale(scale: number, limits: ViewportScaleLimits): number {
  return Math.min(limits.maxScale, Math.max(limits.minScale, scale));
}

function clampOffset(offset: number, maximum: number): number {
  if (maximum === 0) {
    return 0;
  }
  return Math.min(maximum, Math.max(-maximum, offset));
}

function panBounds(
  fittedContent: ViewportSize,
  viewport: ViewportSize,
  scale: number,
): ViewportPoint {
  return {
    x: Math.max(0, (fittedContent.width * scale - viewport.width) / 2),
    y: Math.max(0, (fittedContent.height * scale - viewport.height) / 2),
  };
}

export function canPanContent(
  scale: number,
  fittedContent: ViewportSize,
  viewport: ViewportSize,
): boolean {
  const bounds = panBounds(fittedContent, viewport, scale);
  return bounds.x > 0 || bounds.y > 0;
}

export function clampTransform(
  transform: ViewportTransform,
  fittedContent: ViewportSize,
  viewport: ViewportSize,
  limits: ViewportScaleLimits,
): ViewportTransform {
  const scale = clampScale(transform.scale, limits);
  const bounds = panBounds(fittedContent, viewport, scale);
  return {
    scale,
    x: clampOffset(transform.x, bounds.x),
    y: clampOffset(transform.y, bounds.y),
  };
}

export function zoomContentAtPoint(input: {
  transform: ViewportTransform;
  scale: number;
  focalPoint: ViewportPoint;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
  limits: ViewportScaleLimits;
}): ViewportTransform {
  const scale = clampScale(input.scale, input.limits);
  const viewportCenter = {
    x: input.viewport.width / 2,
    y: input.viewport.height / 2,
  };
  const contentPoint = {
    x: (input.focalPoint.x - viewportCenter.x - input.transform.x) / input.transform.scale,
    y: (input.focalPoint.y - viewportCenter.y - input.transform.y) / input.transform.scale,
  };
  return clampTransform(
    {
      scale,
      x: input.focalPoint.x - viewportCenter.x - contentPoint.x * scale,
      y: input.focalPoint.y - viewportCenter.y - contentPoint.y * scale,
    },
    input.fittedContent,
    input.viewport,
    input.limits,
  );
}

/** What a double tap does: zoom in on the tapped spot, or back to the whole content. */
export function doubleTapContent(
  input: Parameters<typeof zoomContentAtPoint>[0],
): ViewportTransform {
  return input.transform.scale === FIT_TRANSFORM.scale ? zoomContentAtPoint(input) : FIT_TRANSFORM;
}

export function panContent(input: {
  transform: ViewportTransform;
  delta: ViewportPoint;
  fittedContent: ViewportSize;
  viewport: ViewportSize;
  limits: ViewportScaleLimits;
}): ViewportTransform {
  return clampTransform(
    {
      ...input.transform,
      x: input.transform.x + input.delta.x,
      y: input.transform.y + input.delta.y,
    },
    input.fittedContent,
    input.viewport,
    input.limits,
  );
}
