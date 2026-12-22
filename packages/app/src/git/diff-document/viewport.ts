export interface DiffViewport {
  width: number;
  height: number;
}

export function retainDiffViewport(current: DiffViewport, next: DiffViewport): DiffViewport {
  if (next.width <= 0 || next.height <= 0) return current;
  if (current.width === next.width && current.height === next.height) return current;
  return next;
}

/** A stretch of the scrolled document, in its own coordinates. */
export interface DocumentSpan {
  top: number;
  bottom: number;
}

/**
 * The scroll offset that shows `span` in `visibleHeight`, moving no further than needed, or null
 * when it already shows. A span taller than the view shows its top.
 */
export function scrollTopRevealing(
  span: DocumentSpan,
  scrollTop: number,
  visibleHeight: number,
): number | null {
  const lowest = Math.max(scrollTop, span.bottom - visibleHeight);
  const next = Math.max(0, Math.min(lowest, span.top));
  return next === scrollTop ? null : next;
}

/** Maximum vertical scroll offset including bottom clearance inset below the last line. */
export function maxDiffScrollTop(
  modelHeight: number,
  viewportHeight: number,
  contentInsetBottom = 0,
): number {
  return Math.max(0, Math.max(modelHeight, viewportHeight) + contentInsetBottom - viewportHeight);
}
