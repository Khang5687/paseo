/**
 * Where a list must scroll, in pixels from its start, so an item is on the screen; null when the
 * item already is. The item lands in the middle, so its neighbours show too; one cut off at the
 * edge only moves as far as it needs.
 */
export function resolveRevealOffset(input: {
  /** The list's own size on the screen, and what floats over its end. */
  viewSize: number;
  endInset: number;
  contentSize: number;
  /** How far the list is scrolled now. */
  offset: number;
  /** The item, measured from the start of the content. */
  start: number;
  size: number;
}): number | null {
  const { viewSize, endInset, contentSize, offset, start, size } = input;
  const end = start + size;
  const viewEnd = offset + viewSize - endInset;
  if (start >= offset && end <= viewEnd) return null;
  let target = start - (viewSize - endInset - size) / 2;
  if (start < offset && end > offset) target = start;
  else if (start < viewEnd && end > viewEnd) target = offset + end - viewEnd;
  return Math.min(Math.max(0, target), Math.max(0, contentSize - viewSize));
}
