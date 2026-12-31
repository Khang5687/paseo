import { useCallback, useRef } from "react";
import { useWindowDimensions, type LayoutChangeEvent } from "react-native";
import { composerMinInputHeight } from "@/constants/presentation";
import { useKeyedState } from "@/hooks/use-keyed-state";
import {
  useComposerInputHeightStore,
  type ComposerInputLayout,
} from "@/stores/composer-input-height-store";
import { clampComposerInputHeight, resolveComposerMaxInputHeight } from "./state";

/** One line of text: the least the input takes, and what it goes back to once a draft is sent. */
export const MIN_INPUT_HEIGHT = composerMinInputHeight;

/**
 * How tall the message box's text area is. It grows with the text up to a cap. A drag on the grab
 * bar makes it exactly as tall as he dragged it, also when it is empty, until that draft is sent;
 * from then on the dragged height is only the cap.
 */
export function useComposerInputHeight({
  isCompact,
  documentKey,
}: {
  isCompact: boolean;
  /** The draft in the box. A drag belongs to the draft it was made in. */
  documentKey: string;
}) {
  const { height: windowHeight } = useWindowDimensions();
  const layout: ComposerInputLayout = isCompact ? "compact" : "wide";
  const preferredHeight = useComposerInputHeightStore((state) => state[layout]);
  const setPreferredHeight = useComposerInputHeightStore((state) => state.setMaxInputHeight);
  const resetPreferredHeight = useComposerInputHeightStore((state) => state.resetMaxInputHeight);
  const [draggedHeight, setDraggedHeight] = useKeyedState<number | null>(
    `${layout}:${documentKey}`,
    null,
  );
  const bounds = { windowHeight, minHeight: MIN_INPUT_HEIGHT };
  const heldHeight =
    draggedHeight === null ? null : clampComposerInputHeight(draggedHeight, bounds);

  // The rendered input height, so a drag starts from what the user sees.
  const surfaceHeightRef = useRef(MIN_INPUT_HEIGHT);
  const dragOriginHeightRef = useRef(MIN_INPUT_HEIGHT);
  const dragRef = useRef<number | null>(null);
  const onInputLayout = useCallback((event: LayoutChangeEvent) => {
    surfaceHeightRef.current = event.nativeEvent.layout.height;
  }, []);
  const onDragStart = useCallback(() => {
    dragOriginHeightRef.current = surfaceHeightRef.current;
  }, []);
  const onDragMove = useCallback(
    (deltaY: number) => {
      const nextHeight = clampComposerInputHeight(dragOriginHeightRef.current - deltaY, {
        windowHeight,
        minHeight: MIN_INPUT_HEIGHT,
      });
      dragRef.current = nextHeight;
      setDraggedHeight(nextHeight);
    },
    [setDraggedHeight, windowHeight],
  );
  const onDragEnd = useCallback(() => {
    const height = dragRef.current;
    dragRef.current = null;
    if (height !== null) setPreferredHeight(layout, height);
  }, [layout, setPreferredHeight]);
  /** The draft is on its way: the box is small again. */
  const release = useCallback(() => setDraggedHeight(null), [setDraggedHeight]);
  const onReset = useCallback(() => {
    release();
    resetPreferredHeight(layout);
  }, [layout, release, resetPreferredHeight]);

  return {
    /** The dragged height. It is not a minimum: with the keyboard up the box may have less room. */
    height: heldHeight ?? undefined,
    maxHeight:
      heldHeight ??
      resolveComposerMaxInputHeight({ ...bounds, compact: isCompact, preferredHeight }),
    onInputLayout,
    onDragStart,
    onDragMove,
    onDragEnd,
    onReset,
    release,
  };
}
