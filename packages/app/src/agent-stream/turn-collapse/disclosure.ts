import type { LiveTurnInfo } from "./model";

/** Which turns are open in one chat, and why. */
export interface TurnDisclosure {
  agentId: string;
  /** Turns the reader opened from their summary line. */
  expandedHostIds: ReadonlySet<string>;
  /** Turns that ended with a tool call or group open inside them. They stay as they ran. */
  unfoldedHostIds: ReadonlySet<string>;
  /**
   * Turns that ended while the reader was away from the end, with the calls inside them. They
   * stay as they ran until the reader is back at the end: folding sooner takes away the text
   * being read, and never folding leaves every such turn open for good.
   */
  awaitingEnd: ReadonlyMap<string, readonly string[]>;
  liveTurn: LiveTurnInfo | null;
}

type HasOpenDisclosure = (callIds: readonly string[]) => boolean;

export function createTurnDisclosure(agentId: string): TurnDisclosure {
  return {
    agentId,
    expandedHostIds: new Set(),
    unfoldedHostIds: new Set(),
    awaitingEnd: new Map(),
    liveTurn: null,
  };
}

/** Returns the same object when nothing changed, so a render can call it on every update. */
export function syncLiveTurn(
  previous: TurnDisclosure,
  input: {
    agentId: string;
    liveTurn: LiveTurnInfo | null;
    hasOpenDisclosure: HasOpenDisclosure;
    isFollowingEnd: boolean;
  },
): TurnDisclosure {
  const { agentId, liveTurn } = input;
  if (previous.agentId !== agentId) return { ...createTurnDisclosure(agentId), liveTurn };
  const ended = previous.liveTurn;
  if (ended?.hostId === liveTurn?.hostId) {
    return ended?.callIds.length === liveTurn?.callIds.length
      ? previous
      : { ...previous, liveTurn };
  }
  if (!ended) return { ...previous, liveTurn };
  if (input.hasOpenDisclosure(ended.callIds)) {
    return {
      ...previous,
      liveTurn,
      unfoldedHostIds: new Set(previous.unfoldedHostIds).add(ended.hostId),
    };
  }
  if (!input.isFollowingEnd) {
    return {
      ...previous,
      liveTurn,
      awaitingEnd: new Map(previous.awaitingEnd).set(ended.hostId, ended.callIds),
    };
  }
  return { ...previous, liveTurn };
}

/** Folds the turns that waited for the reader, except one where a call is open now. */
export function returnToEnd(
  previous: TurnDisclosure,
  hasOpenDisclosure: HasOpenDisclosure,
): TurnDisclosure {
  if (previous.awaitingEnd.size === 0) return previous;
  const unfoldedHostIds = new Set(previous.unfoldedHostIds);
  for (const [hostId, callIds] of previous.awaitingEnd) {
    if (hasOpenDisclosure(callIds)) unfoldedHostIds.add(hostId);
  }
  return { ...previous, unfoldedHostIds, awaitingEnd: new Map() };
}

export function setTurnExpanded(
  previous: TurnDisclosure,
  hostId: string,
  expanded: boolean,
): TurnDisclosure {
  if (previous.expandedHostIds.has(hostId) === expanded) return previous;
  const expandedHostIds = new Set(previous.expandedHostIds);
  if (expanded) expandedHostIds.add(hostId);
  else expandedHostIds.delete(hostId);
  return { ...previous, expandedHostIds };
}

/** Every turn that is over but still shown as it ran. */
export function getUnfoldedHostIds(disclosure: TurnDisclosure): ReadonlySet<string> {
  if (disclosure.awaitingEnd.size === 0) return disclosure.unfoldedHostIds;
  return new Set([...disclosure.unfoldedHostIds, ...disclosure.awaitingEnd.keys()]);
}
