import { useEffect, useRef, useState } from "react";

import { stepTogether } from "@/components/indicator-motion/step-together";
import { isWeb } from "@/constants/platform";
import { isAppBehind, subscribeToAppBehind } from "@/desktop/app-behind/state";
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

/** A text that grows between two renders. */
export interface LiveText {
  /** The text now, or null while only the rendered one counts. */
  read(): string | null;
  subscribe(listener: () => void): () => void;
}

/** The text to reveal. A render can bring less than the live text had already told. */
function currentTarget(told: string, text: string, live: LiveText | undefined): string {
  if (!live) return text;
  const now = live.read();
  if (now !== null) return now;
  return told.length > text.length && told.startsWith(text) ? told : text;
}

/**
 * Binds the paced reveal in @/agent-stream/text-reveal to a frame clock.
 *
 * All of the policy — what is revealed when, and where it is safe to cut — lives
 * in that module and is tested there. This hook only owns the wiring: it sleeps until the next
 * step and reveals from the timer. React commits after the callback that set the state, so a reveal
 * from an animation frame would draw the window twice: that frame, and the one with the text in it.
 *
 * With `liveText`, text that arrives moves the target without a render: nothing on the screen
 * changes until the next step.
 *
 * Behind another Mac app nobody follows the words, so a step comes five times a second and shows
 * all there is. Coming back shows the rest at once.
 */
export function useRevealedText(text: string, phase: MarkdownPhase, liveText?: LiveText): string {
  const pacingSupported = isTextRevealPacingSupported();
  const stateRef = useRef<TextRevealState>(beginTextReveal(text));
  const [, forceRender] = useState(0);
  const lastStepRef = useRef<number | null>(null);
  const cancelNextStepRef = useRef<(() => void) | null>(null);

  stateRef.current = retargetTextReveal(
    stateRef.current,
    phase === "streaming" ? currentTarget(stateRef.current.target, text, liveText) : text,
  );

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
    const waitForNextStep = () => {
      const timerId = setTimeout(
        onStep,
        msUntilNextTextRevealStep(performance.now(), isAppBehind()),
      );
      cancelNextStepRef.current = () => clearTimeout(timerId);
    };
    const onStep = () => {
      if (isWeb && document.visibilityState === "hidden") {
        // The first frame drawn once the window shows again.
        const frameId = requestAnimationFrame(onStep);
        cancelNextStepRef.current = () => cancelAnimationFrame(frameId);
        return;
      }
      stepTogether(reveal);
    };
    const reveal = () => {
      cancelNextStepRef.current = null;
      const frame = nextTextRevealFrame(lastStepRef.current, performance.now());
      if (!frame) {
        waitForNextStep();
        return;
      }
      lastStepRef.current = frame.step;

      const next = isAppBehind()
        ? completeTextReveal(stateRef.current)
        : advanceTextReveal(stateRef.current, frame.elapsedMs);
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

    const resume = () => {
      if (isTextRevealSettled(stateRef.current)) {
        lastStepRef.current = null;
        return;
      }
      // A step that is waited for goes on with the new text as its target.
      if (!cancelNextStepRef.current) waitForNextStep();
    };
    const follow = () => {
      const now = liveText?.read() ?? null;
      if (now !== null) stateRef.current = retargetTextReveal(stateRef.current, now);
      resume();
    };
    // Text can have come between the render and this effect.
    follow();
    const unsubscribe = [
      liveText?.subscribe(follow),
      subscribeToAppBehind(() => {
        if (isAppBehind()) return;
        cancelNextStepRef.current?.();
        cancelNextStepRef.current = null;
        settle();
      }),
    ];
    return () => unsubscribe.forEach((stop) => stop?.());
  }, [text, pacingSupported, phase, liveText]);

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
  // Nothing is left for the effect to reveal, which would render every arrival a second time.
  stateRef.current = completeTextReveal(stateRef.current);
  // Painted whole as it arrives, an arrival can still end inside a closing fence.
  return phase === "streaming" ? withholdPartialClosingFence(text) : text;
}
