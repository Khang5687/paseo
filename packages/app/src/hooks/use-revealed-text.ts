import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { isWeb } from "@/constants/platform";
import {
  advanceTextReveal,
  beginTextReveal,
  completeTextReveal,
  isTextRevealPacingSupported,
  isTextRevealSettled,
  msUntilNextTextRevealStep,
  nextTextRevealFrame,
  retargetTextReveal,
  type TextRevealState,
  visibleRevealedText,
  withholdPartialClosingFence,
} from "@/agent-stream/text-reveal";
export type MarkdownPhase = "streaming" | "complete";

/**
 * Binds the paced reveal in @/agent-stream/text-reveal to a frame clock.
 *
 * All of the policy — what is revealed when, and where it is safe to cut — lives
 * in that module and is tested there. This hook only owns the wiring: it sleeps until the next
 * step, and on web reveals in the first frame after it. React has to commit inside that frame's
 * callback. Left to its scheduler it commits after the frame, and the window is drawn twice: once
 * for the indicators that turn over in that frame, and once for the text.
 */
export function useRevealedText(text: string, phase: MarkdownPhase): string {
  const pacingSupported = isTextRevealPacingSupported();
  const stateRef = useRef<TextRevealState>(beginTextReveal(text));
  const [, forceRender] = useState(0);
  const lastStepRef = useRef<number | null>(null);
  const cancelNextStepRef = useRef<(() => void) | null>(null);

  stateRef.current = retargetTextReveal(stateRef.current, text);

  useEffect(() => {
    const settle = () => {
      lastStepRef.current = null;
      const next = completeTextReveal(stateRef.current);
      if (next !== stateRef.current) {
        stateRef.current = next;
        forceRender((tick) => tick + 1);
      }
    };

    if (!pacingSupported || phase !== "streaming") {
      settle();
      return;
    }
    if (isTextRevealSettled(stateRef.current)) {
      lastStepRef.current = null;
      return;
    }
    // A step that is waited for goes on with the new text as its target.
    if (cancelNextStepRef.current) return;

    const waitForNextStep = () => {
      const timerId = setTimeout(onStep, msUntilNextTextRevealStep(performance.now()));
      cancelNextStepRef.current = () => clearTimeout(timerId);
    };
    const onStep = () => {
      if (!isWeb) {
        reveal();
        return;
      }
      // The next frame is the one the indicators turn over in. A hidden window has none until it
      // shows again.
      const frameId = requestAnimationFrame(() => flushSync(reveal));
      cancelNextStepRef.current = () => cancelAnimationFrame(frameId);
    };
    const reveal = () => {
      cancelNextStepRef.current = null;
      const frame = nextTextRevealFrame(lastStepRef.current, performance.now());
      if (!frame) {
        waitForNextStep();
        return;
      }
      lastStepRef.current = frame.step;

      const next = advanceTextReveal(stateRef.current, frame.elapsedMs);
      if (next !== stateRef.current) {
        stateRef.current = next;
        forceRender((count) => count + 1);
      }
      if (isTextRevealSettled(stateRef.current)) {
        // The pause until more text arrives is not time the reveal has to catch up on.
        lastStepRef.current = null;
      } else {
        waitForNextStep();
      }
    };

    waitForNextStep();
  }, [text, pacingSupported, phase]);

  useEffect(
    () => () => {
      cancelNextStepRef.current?.();
      cancelNextStepRef.current = null;
    },
    [pacingSupported, phase],
  );

  if (pacingSupported) {
    if (phase !== "streaming") {
      stateRef.current = completeTextReveal(stateRef.current);
      return text;
    }
    return visibleRevealedText(stateRef.current, { streaming: true });
  }
  // Painted whole as it arrives, an arrival can still end inside a closing fence.
  return phase === "streaming" ? withholdPartialClosingFence(text) : text;
}
