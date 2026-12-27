import type { LiveTurnInfo } from "./model";

/** Which turns are open in one chat, and why. */
export interface TurnDisclosure {
  agentId: string;
  /** Turns the reader opened from their summary line. */
  expandedHostIds: ReadonlySet<string>;
  /**
   * Segment keys and call IDs of turns that ended with a tool call or group open inside them.
   * They stay as they ran.
   */
  unfoldedCallIds: ReadonlySet<string>;
  /**
   * Turns that ended while the reader was away from the end, by segment key, with the calls
   * inside them. They stay as they ran until the reader is back at the end: folding sooner takes
   * away the text being read, and never folding leaves every such turn open for good.
   */
  awaitingEnd: ReadonlyMap<string, readonly string[]>;
  liveTurn: LiveTurnInfo | null;
}

type HasOpenDisclosure = (callIds: readonly string[]) => boolean;

/** An older page can bring the prompt of a running turn, which changes its segment key. */
function isSameSegment(previous: LiveTurnInfo | null, next: LiveTurnInfo | null): boolean {
  if (!previous || !next) return previous === next;
  if (previous.segmentKey === next.segmentKey) return true;
  const firstCallId = previous.callIds[0];
  return firstCallId !== undefined && next.callIds.includes(firstCallId);
}

function withTurn(
  ids: ReadonlySet<string>,
  segmentKey: string,
  callIds: readonly string[],
): ReadonlySet<string> {
  return new Set([...ids, segmentKey, ...callIds]);
}

export function createTurnDisclosure(agentId: string): TurnDisclosure {
  return {
    agentId,
    expandedHostIds: new Set(),
    unfoldedCallIds: new Set(),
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
  if (isSameSegment(ended, liveTurn)) {
    return ended?.segmentKey === liveTurn?.segmentKey &&
      ended?.callIds.length === liveTurn?.callIds.length
      ? previous
      : { ...previous, liveTurn };
  }
  if (!ended) return { ...previous, liveTurn };
  if (input.hasOpenDisclosure(ended.callIds)) {
    return {
      ...previous,
      liveTurn,
      unfoldedCallIds: withTurn(previous.unfoldedCallIds, ended.segmentKey, ended.callIds),
    };
  }
  if (!input.isFollowingEnd) {
    return {
      ...previous,
      liveTurn,
      awaitingEnd: new Map(previous.awaitingEnd).set(ended.segmentKey, ended.callIds),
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
  let unfoldedCallIds = previous.unfoldedCallIds;
  for (const [segmentKey, callIds] of previous.awaitingEnd) {
    if (hasOpenDisclosure(callIds)) {
      unfoldedCallIds = withTurn(unfoldedCallIds, segmentKey, callIds);
    }
  }
  return { ...previous, unfoldedCallIds, awaitingEnd: new Map() };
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

/** Segment keys and call IDs of every turn that is over but still shown as it ran. */
export function getUnfoldedCallIds(disclosure: TurnDisclosure): ReadonlySet<string> {
  let ids = disclosure.unfoldedCallIds;
  for (const [segmentKey, callIds] of disclosure.awaitingEnd) {
    ids = withTurn(ids, segmentKey, callIds);
  }
  return ids;
}
