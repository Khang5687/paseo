import type { WaitingBoxAddress } from "./index";

/** A chat that asks, and the box in it. */
export interface WaitingStop {
  agentId: string;
  /** Null for a command or a plain reply: the chat itself is all there is to go to. */
  box: WaitingBoxAddress | null;
}

/** The chat "next" went to last. A chat he opened himself is not one he has gone through to. */
let cameTo: string | null = null;

export function rememberStop(agentId: string | null): void {
  cameTo = agentId;
}

/** Where he stands without a box to say so: at the chat on screen that "next" brought him to. */
export function findStopWithoutBox(
  stops: readonly WaitingStop[],
  shownAgentIds: readonly string[],
): number {
  return stops.findIndex(
    ({ agentId, box }) => !box && agentId === cameTo && shownAgentIds.includes(agentId),
  );
}

/**
 * The next chat of this workspace for a finger, which has no keyboard in a box to go by: from the
 * chat "next" brought him to, on to those after it; else from the first. A chat on screen is
 * passed over.
 */
export function nextChatByTouch(
  stops: readonly WaitingStop[],
  shownAgentIds: readonly string[],
): WaitingStop | undefined {
  const isShown = ({ agentId }: WaitingStop) => shownAgentIds.includes(agentId);
  const at = stops.findIndex((stop) => stop.agentId === cameTo && isShown(stop));
  return stops.slice(at + 1).find((stop) => !isShown(stop));
}
