import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { ScrollView, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { useSettledKeyboardHeight } from "@/keyboard/shift";
import { useViewportSnapshot } from "@/shell-layout";
import { scrollTopRevealing, type DocumentSpan } from "./viewport";

/**
 * Scrolls the diff until its open comment box, buttons included, sits above the keyboard. It runs
 * when the keyboard settles and when a box is laid out while the keyboard is already up, never on
 * typing, so a reader who scrolled away from the box stays where they are.
 *
 * Returns the callback that reports where the box is.
 */
export function useRevealReviewEditor({
  rootRef,
  scrollRef,
  scrollTop,
  editing,
}: {
  /** The stationary view the diff scrolls in. */
  rootRef: RefObject<View | null>;
  scrollRef: RefObject<ScrollView | null>;
  scrollTop: SharedValue<number>;
  editing: boolean;
}): (span: DocumentSpan) => void {
  const windowHeight = useViewportSnapshot().height;
  const keyboardHeight = useSettledKeyboardHeight();
  const spanRef = useRef<DocumentSpan | null>(null);

  const reveal = useCallback(() => {
    if (!spanRef.current || keyboardHeight === 0) return;
    rootRef.current?.measureInWindow((_x, y, _width, height) => {
      const span = spanRef.current;
      if (!span) return;
      const visibleHeight = Math.min(height, windowHeight - keyboardHeight - y);
      const next = scrollTopRevealing(span, scrollTop.get(), visibleHeight);
      if (next !== null) scrollRef.current?.scrollTo({ y: next, animated: true });
    });
  }, [keyboardHeight, rootRef, scrollRef, scrollTop, windowHeight]);

  useEffect(() => {
    if (editing) reveal();
    else spanRef.current = null;
  }, [editing, reveal]);

  return useCallback(
    (span) => {
      spanRef.current = span;
      reveal();
    },
    [reveal],
  );
}
