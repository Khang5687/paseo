import type { AgentMessagesSearchPayload } from "@getpaseo/client/internal/daemon-client";

export type HostMessageMatch = AgentMessagesSearchPayload["results"][number];

/** One chat that matched, with the host it lives on. */
export interface MessageMatch extends HostMessageMatch {
  serverId: string;
}

/** What one host answered for the current query. */
export interface HostMessagePage {
  serverId: string;
  payload: AgentMessagesSearchPayload;
}

export interface MergedMessageMatches {
  /** Newest match first, across every host. */
  matches: MessageMatch[];
  /** A host holds more than it sent. */
  hasMore: boolean;
}

/**
 * Hosts rank their own chats, but ranks do not compare across hosts; the time of each chat's
 * newest match does, so the merged list is ordered by that alone.
 */
export function mergeHostPages(pages: readonly HostMessagePage[]): MergedMessageMatches {
  const matches = pages.flatMap((page) =>
    page.payload.results.map((result) => ({ ...result, serverId: page.serverId })),
  );
  matches.sort(
    (left, right) =>
      Date.parse(right.hit.at) - Date.parse(left.hit.at) ||
      left.serverId.localeCompare(right.serverId) ||
      left.agentId.localeCompare(right.agentId),
  );
  return { matches, hasMore: pages.some((page) => page.payload.nextCursor !== null) };
}

export interface MessageIndexingProgress {
  /** Histories the hosts' indexes hold. */
  indexed: number;
  /** Histories the hosts have, old chats still waiting to be read included. */
  total: number;
}

/** Null when every host searched everything it has. */
export function indexingProgress(
  pages: readonly HostMessagePage[],
): MessageIndexingProgress | null {
  let indexed = 0;
  let total = 0;
  for (const { payload } of pages) {
    indexed += Math.min(payload.indexing.indexed, payload.indexing.total);
    total += payload.indexing.total;
  }
  return indexed < total ? { indexed, total } : null;
}
