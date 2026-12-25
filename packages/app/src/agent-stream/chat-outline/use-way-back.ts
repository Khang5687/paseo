import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useStableEvent } from "@/hooks/use-stable-event";
import type { NearBottom } from "../near-bottom";
import type { StreamViewportHandle } from "../strategy";
import { findCurrentMessage } from "./messages";
import type { ActivePromptSource } from "./model";
import type { OwnMessages } from "./use-own-messages";

/** A jump can touch the end for a moment while its rows get their height. */
const AT_END_MS = 600;

/**
 * The way back after a jump. From the end of the chat that is the arrow, which shows by then. From
 * anywhere else the first place is kept through a run of jumps, until it is used or the reader
 * reaches the end.
 */
export function useWayBack(input: {
  messages: OwnMessages;
  reading: ActivePromptSource;
  nearBottom: NearBottom;
  viewportRef: RefObject<StreamViewportHandle | null>;
  onJump: (seq: number) => void;
  onCancelJump: () => void;
}) {
  const { messages, reading, nearBottom, viewportRef, onJump, onCancelJump } = input;
  const [hasBack, setHasBack] = useState(false);
  const goRef = useRef<(() => void) | null>(null);
  const forget = useCallback(() => {
    goRef.current = null;
    setHasBack(false);
  }, []);
  useEffect(() => {
    if (!hasBack) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = nearBottom.subscribe(() => {
      clearTimeout(timer);
      if (nearBottom.get()) timer = setTimeout(forget, AT_END_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [forget, hasBack, nearBottom]);

  const remember = useStableEvent(() => {
    if (goRef.current || nearBottom.get()) return;
    const returnToPlace = viewportRef.current?.rememberPlace?.() ?? null;
    const seq = messages.all[findCurrentMessage(messages.all, reading.getActiveSeq())]?.seq;
    if (!returnToPlace && seq === undefined) return;
    goRef.current = () => {
      if (!returnToPlace?.() && seq !== undefined) onJump(seq);
    };
    setHasBack(true);
  });
  const goBack = useCallback(() => {
    const go = goRef.current;
    forget();
    onCancelJump();
    go?.();
  }, [forget, onCancelJump]);
  return { hasBack, remember, goBack };
}
