import type { View } from "react-native";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where a view stands in the window as of the last commit, on every platform and at once. Two views
 * in one moving box are only as far apart as they are laid out, also while a keyboard moves both.
 */
export function boundsOf(view: View | null | undefined): Bounds | null {
  if (!view) return null;
  // React Native's views have the method too; its types do not say so.
  const measured = view as unknown as { getBoundingClientRect(): Bounds };
  // A plain object: a DOMRect has nothing of its own to copy.
  const { x, y, width, height } = measured.getBoundingClientRect();
  return { x, y, width, height };
}
