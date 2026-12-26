import { initialUiBaseFontSize } from "@/constants/presentation";

/** How much bigger the Interface size is than the one the app starts with; never below 1. */
export function textScale(
  baseFontSize: number,
  defaultFontSize: number = initialUiBaseFontSize,
): number {
  return Math.max(1, baseFontSize / defaultFontSize);
}

/**
 * The line height of `base` or `sm` text that is `line` high at the size the app starts with. A
 * one-line text cuts what its line does not hold, so a fixed number loses the tails of g, p and y
 * at a bigger Interface size.
 */
export function textLine(
  theme: { fontSize: { base: number } },
  line: number,
  defaultFontSize?: number,
): number {
  return Math.ceil(line * textScale(theme.fontSize.base, defaultFontSize));
}
