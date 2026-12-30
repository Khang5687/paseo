import type { ContentFadeProps } from "./types";

/** Fades scrolled content out at an edge. See `./index.tsx`. */
export function ContentFade({ left, right, children }: ContentFadeProps) {
  // Android's own scroll view does it: only the two strips go through a gradient.
  return children({ props: { fadingEdgeLength: { start: left, end: right } } });
}
