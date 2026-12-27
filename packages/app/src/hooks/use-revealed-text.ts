import { useEffect, useRef, useState } from "react";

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
 * step and takes the first frame after it. Asking for every frame instead would wake the page at
 * the display's rate, 120 times a second on a ProMotion screen, to reveal nothing in most of them.
 */
export function useRevealedText(text: string, phase: MarkdownPhase): string {
  const pacingSupported = isTextRevealPacingSupported();
  const stateRef = useRef<TextRevealState>(beginTextReveal(text));
  const [, forceRender] = useState(0);
  const lastStepRef = useRef<number | null>(null);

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
    if (typeof requestAnimationFrame !== "function") {
      settle();
      return;
    }

    let frameId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const waitForNextStep = () => {
      timerId = setTimeout(() => {
        frameId = requestAnimationFrame(tick);
      }, msUntilNextTextRevealStep(performance.now()));
    };
    const tick = (timestamp: number) => {
      const frame = nextTextRevealFrame(lastStepRef.current, timestamp);
      if (!frame) {
        // The frame began before the step did.
        frameId = requestAnimationFrame(tick);
        return;
      }
      lastStepRef.current = frame.step;

      const next = advanceTextReveal(stateRef.current, frame.elapsedMs);
      if (next !== stateRef.current) {
        stateRef.current = next;
        forceRender((count) => count + 1);
      }
      if (!isTextRevealSettled(stateRef.current)) {
        waitForNextStep();
      }
    };

    waitForNextStep();
    return () => {
      if (timerId !== null) clearTimeout(timerId);
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [text, pacingSupported, phase]);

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
