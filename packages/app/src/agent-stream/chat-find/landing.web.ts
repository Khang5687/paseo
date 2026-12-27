import { useEffect, useState, type RefObject } from "react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { subscribeMessageJumps, takeMessageJump } from "@/message-search";
import { setHighlightStrength } from "@/styles/highlight-marks.web";
import type { ChatFindModel } from "./model";

/** How long a landed match stays marked before it fades. */
const LANDED_HOLD_MS = 2000;
const LANDED_FADE_MS = 800;

/**
 * Takes the jump a search result asked for when this chat is the one showing: the matched
 * message is revealed and its words marked, without find open, and the mark then fades away.
 * A jump that asks for find opens it on the query instead, to step through every match.
 */
export function useLandedMatch(input: {
  model: ChatFindModel;
  serverId: string;
  state: ReturnType<ChatFindModel["getSnapshot"]>;
  agentId: string;
  active: boolean;
  /** The element around this chat's words, where the mark fades. */
  root: RefObject<HTMLElement | null>;
}): void {
  const { model, state, serverId, agentId, active, root } = input;
  const [landed, setLanded] = useState(false);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!active) return;
    const take = () => {
      const jump = takeMessageJump(serverId, agentId);
      if (!jump) return;
      if (jump.find) {
        model.open();
        model.setQuery(jump.find);
        return;
      }
      setLanded(true);
      model.land({ query: jump.needle, epoch: jump.epoch, seq: jump.seq, role: jump.role });
    };
    take();
    return subscribeMessageJumps(take);
  }, [active, agentId, model, serverId]);

  const { open, phase, selectedItemId } = state;
  useEffect(() => {
    if (!landed) return;
    // Opening find takes the mark over; a match that never showed has nothing to fade.
    if (open) {
      setLanded(false);
      return;
    }
    if (phase === "error" || (phase === "ready" && !selectedItemId)) {
      setLanded(false);
      model.close();
      return;
    }
    if (phase !== "ready") return;
    const marked = root.current;
    let frame = 0;
    const finish = () => {
      setLanded(false);
      model.close();
    };
    const hold = setTimeout(() => {
      if (reducedMotion) {
        finish();
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const left = Math.max(0, 1 - (now - start) / LANDED_FADE_MS);
        if (marked) setHighlightStrength(marked, left);
        if (left > 0) frame = requestAnimationFrame(step);
        else finish();
      };
      frame = requestAnimationFrame(step);
    }, LANDED_HOLD_MS);
    return () => {
      clearTimeout(hold);
      cancelAnimationFrame(frame);
      if (marked) setHighlightStrength(marked, null);
    };
  }, [root, landed, model, open, phase, reducedMotion, selectedItemId]);
}
