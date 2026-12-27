import type { AgentMessagesSearchPayload } from "@getpaseo/client/internal/daemon-client";

export type HostMessageMatch = AgentMessagesSearchPayload["results"][number];

/** One chat that matched, with the host it lives on. */
export interface MessageMatch extends HostMessageMatch {
  serverId: string;
  /** Found in the copy this host keeps of `serverId`'s chats, because `serverId` did not answer. */
  heldBy?: string;
}

/** What one host answered for the current query. */
export interface HostMessagePage {
  serverId: string;
  payload: AgentMessagesSearchPayload;
  /** The page came from the copy `heldBy` keeps of `serverId`'s chats. */
  heldBy?: string;
}

export interface MergedMessageMatches {
  /** Newest match first, across every host. */
  matches: MessageMatch[];
  /** A host holds more than it sent. */
  hasMore: boolean;
}

/**
 * Hosts rank their own chats, but ranks do not compare across hosts; the time of each chat's
 * newest match does, so the merged list is ordered by that alone. A host's own answer wins over
 * any copy of it, and one copy of a chat is shown at most once.
 */
export function mergeHostPages(pages: readonly HostMessagePage[]): MergedMessageMatches {
  const live = new Set(pages.filter((page) => !page.heldBy).map((page) => page.serverId));
  const used = pages.filter((page) => !page.heldBy || !live.has(page.serverId));
  const seen = new Set<string>();
  const matches: MessageMatch[] = [];
  for (const page of used) {
    for (const result of page.payload.results) {
      const key = `${page.serverId}\u0000${result.agentId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        ...result,
        serverId: page.serverId,
        ...(page.heldBy ? { heldBy: page.heldBy } : {}),
      });
    }
  }
  matches.sort(
    (left, right) =>
      Date.parse(right.hit.at) - Date.parse(left.hit.at) ||
      left.serverId.localeCompare(right.serverId) ||
      left.agentId.localeCompare(right.agentId),
  );
  return { matches, hasMore: used.some((page) => page.payload.nextCursor !== null) };
}

/** A host whose own chats were not searched, and another host that may keep a copy of them. */
export interface MessageCopyAsk {
  sourceServerId: string;
  holderServerId: string;
}

/** Every pairing of a host that did not answer with a connected host that keeps copies. */
export function messageCopyAsks(input: {
  unanswered: readonly string[];
  holders: readonly string[];
}): MessageCopyAsk[] {
  return input.unanswered.flatMap((sourceServerId) =>
    input.holders
      .filter((holderServerId) => holderServerId !== sourceServerId)
      .map((holderServerId) => ({ sourceServerId, holderServerId })),
  );
}

/** For each host searched through a copy, the host that kept it. A copy with no chats is none. */
export function copiedHosts(pages: readonly HostMessagePage[]): Map<string, string> {
  const copied = new Map<string, string>();
  for (const page of pages) {
    if (!page.heldBy || page.payload.error || page.payload.indexing.total === 0) continue;
    if (!copied.has(page.serverId)) copied.set(page.serverId, page.heldBy);
  }
  return copied;
}

export interface MessageIndexingProgress {
  /** Histories the hosts' indexes hold. */
  indexed: number;
  /** Histories the hosts have, old chats still waiting to be read included. */
  total: number;
}

/** Null when every host searched everything it has. A copy is never still reading. */
export function indexingProgress(
  pages: readonly HostMessagePage[],
): MessageIndexingProgress | null {
  let indexed = 0;
  let total = 0;
  for (const { payload, heldBy } of pages) {
    if (heldBy) continue;
    indexed += Math.min(payload.indexing.indexed, payload.indexing.total);
    total += payload.indexing.total;
  }
  return indexed < total ? { indexed, total } : null;
}
