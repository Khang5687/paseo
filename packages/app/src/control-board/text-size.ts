import { initialUiBaseFontSize } from "@/constants/presentation";

/** Engraved labels stay this large at a small interface size. */
const SMALLEST = 9.5;

/**
 * A size of the board's own print at the owner's Interface size: `size` is what it is at the size
 * the app starts with. Text sizes, line heights and the boxes that are as high as their words use it.
 */
export function boardText(theme: { fontSize: { base: number } }, size: number): number {
  const scaled = (size * theme.fontSize.base) / initialUiBaseFontSize;
  return Math.round(Math.max(scaled, Math.min(size, SMALLEST)) * 2) / 2;
}
