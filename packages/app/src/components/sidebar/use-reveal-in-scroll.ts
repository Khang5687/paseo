import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { View } from "react-native";
import { resolveRevealOffset } from "@/components/sidebar/reveal-offset";
import { isWeb } from "@/constants/platform";

/**
 * Rows and chips keep landing for a while after a start, the far rows of a long list last (10 s,
 * `near-rows-context.ts`). Until then the item is held on the screen.
 */
const HOLD_MS = 15_000;
/** A drawer that starts to open has no size yet. */
const RETRY_MS = 100;
/** A native scroll lands a few frames after the call; until then the list stands where it was. */
const SETTLE_MS = 300;
/** An item shown this soon after a press in the list is what he pressed: he already sees it. */
const PRESS_MS = 2000;
/** A press, a finger, or a wheel in the list; "click" is also what a key or a screen reader sends. */
const WEB_TOUCHES = ["pointerdown", "touchstart", "wheel", "click"] as const;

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

interface Held {
  item: View;
  /** Where the last reveal left the list; null before the first one. */
  offset: number | null;
  scrolledAt: number;
  until: number;
}

export interface RevealInScroll {
  /**
   * Scrolls the item onto the screen, and holds it there while the content still grows. Not for an
   * item he opens with a press in the list: the list stays where he pressed.
   */
  show: (item: View) => void;
  /** The same item in a new view: a row that moved to another group mounts again. */
  replaced: (item: View) => void;
  /** Call when the content changed size: what landed before the item may have pushed it out. */
  contentChanged: () => void;
  /** Call when the app itself scrolled the list to `offset`; the item comes back on the screen. */
  scrolledByApp: (offset: number) => void;
  /** Lets go of the item: the list now stands where he asked for. */
  release: () => void;
  /** Put it on the view behind `viewportRef`: a finger on the list ends the hold. Native only. */
  onTouchStart: (() => void) | undefined;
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
  const held = useRef<Held | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastPass = useRef(0);
  const pressedAt = useRef(0);
  const pressed = useCallback(() => {
    held.current = null;
    pressedAt.current = Date.now();
  }, []);
  useEffect(() => {
    if (!isWeb) return;
    const list = viewportRef.current as unknown as HTMLElement | null;
    if (!list) return;
    const touched = (event: Event) => {
      if (event.type === "wheel") held.current = null;
      else pressed();
    };
    // Capture: a row may stop its own press from going up.
    const options = { capture: true, passive: true };
    for (const type of WEB_TOUCHES) list.addEventListener(type, touched, options);
    return () => {
      for (const type of WEB_TOUCHES) list.removeEventListener(type, touched, options);
    };
  }, [pressed, viewportRef]);
  const reveal = useCallback(async () => {
    const current = held.current;
    if (!current || Date.now() > current.until) return;
    clearTimeout(retry.current);
    const pass = ++lastPass.current;
    const [viewport, content, box] = await Promise.all([
      measureAlong(viewportRef.current, horizontal),
      measureAlong(contentRef.current, horizontal),
      measureAlong(current.item, horizontal),
    ]);
    // A later pass measured what this one would scroll.
    if (held.current !== current || pass !== lastPass.current) return;
    if (!viewport?.size || !content || !box?.size) {
      retry.current = setTimeout(reveal, RETRY_MS);
      return;
    }
    const contentStart = content.start - contentInset;
    const offset = viewport.start - contentStart;
    if (current.offset !== null && Math.abs(offset - current.offset) > 1) {
      if (Date.now() - current.scrolledAt < SETTLE_MS) {
        retry.current = setTimeout(reveal, RETRY_MS);
      } else {
        // He scrolled since: the list is his now.
        held.current = null;
      }
      return;
    }
    const target = resolveRevealOffset({
      viewSize: viewport.size,
      endInset,
      contentSize: readContentSize?.() ?? content.size,
      offset,
      start: box.start - contentStart,
      size: box.size,
    });
    if (target !== null) {
      scrollTo(target);
      current.scrolledAt = Date.now();
    }
    current.offset = target ?? offset;
  }, [contentInset, contentRef, endInset, horizontal, readContentSize, scrollTo, viewportRef]);
  useEffect(
    () => () => {
      held.current = null;
      clearTimeout(retry.current);
    },
    [],
  );
  return useMemo(
    () => ({
      show: (item) => {
        if (Date.now() - pressedAt.current < PRESS_MS) return;
        held.current = { item, offset: null, scrolledAt: 0, until: Date.now() + HOLD_MS };
        void reveal();
      },
      replaced: (item) => {
        if (!held.current) return;
        held.current = { ...held.current, item };
        void reveal();
      },
      contentChanged: () => void reveal(),
      scrolledByApp: (offset) => {
        if (held.current) held.current = { ...held.current, offset, scrolledAt: Date.now() };
        void reveal();
      },
      release: () => {
        held.current = null;
      },
      onTouchStart: isWeb ? undefined : pressed,
    }),
    [pressed, reveal],
  );
}
