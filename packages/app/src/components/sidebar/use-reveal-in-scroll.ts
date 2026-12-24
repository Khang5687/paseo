import { useCallback, useMemo, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { resolveRevealOffset } from "@/components/sidebar/reveal-offset";

/** Rows and chips keep landing for a while after a start; the item is held on the screen until then. */
const HOLD_MS = 5000;

interface Box {
  start: number;
  size: number;
}

function measureAlong(view: View | null, horizontal: boolean): Promise<Box | null> {
  if (!view) return Promise.resolve(null);
  return new Promise((resolve) => {
    view.measureInWindow((x, y, width, height) =>
      resolve(horizontal ? { start: x, size: width } : { start: y, size: height }),
    );
  });
}

export interface RevealInScroll {
  /** Scrolls the item into the middle, unless it is on the screen already. */
  show: (item: View) => void;
  /** Call when the content changed size: what landed before the item may have pushed it out. */
  contentChanged: () => void;
}

export function useRevealInScroll({
  horizontal = false,
  viewportRef,
  contentRef,
  contentInset = 0,
  endInset = 0,
  readContentSize,
  scrollTo,
}: {
  horizontal?: boolean;
  viewportRef: RefObject<View | null>;
  /** A view that scrolls with the content, `contentInset` after its start. */
  contentRef: RefObject<View | null>;
  contentInset?: number;
  /** What floats over the end of the list. */
  endInset?: number;
  /** The size of the whole content, when `contentRef` is only a part of it. */
  readContentSize?: () => number;
  scrollTo: (offset: number) => void;
}): RevealInScroll {
  const held = useRef<{ item: View; offset: number; until: number } | null>(null);
  const reveal = useCallback(
    async (item: View, heldOffset: number | null) => {
      const [viewport, content, box] = await Promise.all([
        measureAlong(viewportRef.current, horizontal),
        measureAlong(contentRef.current, horizontal),
        measureAlong(item, horizontal),
      ]);
      if (!viewport?.size || !content || !box?.size) return;
      const contentStart = content.start - contentInset;
      const offset = viewport.start - contentStart;
      // He scrolled since: the list is his now.
      if (heldOffset !== null && Math.abs(offset - heldOffset) > 1) return;
      const target = resolveRevealOffset({
        viewSize: viewport.size,
        endInset,
        contentSize: readContentSize?.() ?? content.size,
        offset,
        start: box.start - contentStart,
        size: box.size,
      });
      if (target !== null) scrollTo(target);
      const until = heldOffset === null ? Date.now() + HOLD_MS : (held.current?.until ?? 0);
      held.current = { item, offset: target ?? offset, until };
    },
    [contentInset, contentRef, endInset, horizontal, readContentSize, scrollTo, viewportRef],
  );
  return useMemo(
    () => ({
      show: (item) => void reveal(item, null),
      contentChanged: () => {
        const current = held.current;
        if (current && Date.now() <= current.until) void reveal(current.item, current.offset);
      },
    }),
    [reveal],
  );
}
