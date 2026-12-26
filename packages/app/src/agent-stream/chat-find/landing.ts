import { useEffect, useState } from "react";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { subscribeMessageJumps, takeMessageJump } from "@/message-search";
import type { ChatFindModel } from "./model";

/** How long a landed match stays marked before it fades. */
const LANDED_HOLD_MS = 2000;
const LANDED_FADE_MS = 800;
/** Each step re-renders one message's text, so a few steps make the fade. */
const LANDED_FADE_STEPS = 8;

/**
 * Takes the jump a search result asked for when this chat is the one showing: the matched
 * message is scrolled to and its words marked, and the mark then fades away. A jump that asks for
 * find opens it on the query instead, to step through every match. Returns the mark's opacity: 1
 * while find is open, 0 once nothing is marked.
 */
export function useLandedMark(input: {
  model: ChatFindModel;
  state: ReturnType<ChatFindModel["getSnapshot"]>;
  serverId: string;
  agentId: string;
  active: boolean;
}): number {
  const { model, state, serverId, agentId, active } = input;
  const [opacity, setOpacity] = useState(0);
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
      setOpacity(1);
      model.land({ query: jump.needle, epoch: jump.epoch, seq: jump.seq, role: jump.role });
    };
    take();
    return subscribeMessageJumps(take);
  }, [active, agentId, model, serverId]);

  const landed = opacity > 0;
  const { open, phase, selectedItemId } = state;
  useEffect(() => {
    if (!landed) return;
    // Opening find takes the mark over.
    if (open) {
      setOpacity(0);
      return;
    }
    // A match that never showed has nothing to fade.
    if (phase === "error" || (phase === "ready" && !selectedItemId)) {
      setOpacity(0);
      model.close();
      return;
    }
    if (phase !== "ready") return;
    let step = 0;
    let fade: ReturnType<typeof setInterval> | undefined;
    const finish = () => {
      clearInterval(fade);
      setOpacity(0);
      model.close();
    };
    const hold = setTimeout(() => {
      if (reducedMotion) {
        finish();
        return;
      }
      fade = setInterval(() => {
        step += 1;
        if (step >= LANDED_FADE_STEPS) finish();
        else setOpacity(1 - step / LANDED_FADE_STEPS);
      }, LANDED_FADE_MS / LANDED_FADE_STEPS);
    }, LANDED_HOLD_MS);
    return () => {
      clearTimeout(hold);
      clearInterval(fade);
    };
  }, [landed, model, open, phase, reducedMotion, selectedItemId]);

  return open ? 1 : opacity;
}
