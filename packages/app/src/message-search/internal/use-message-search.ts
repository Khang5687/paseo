import { useEffect, useMemo, useState } from "react";
import type { AgentMessagesSearchFilter } from "@getpaseo/client/internal/daemon-client";
import { useShallow } from "zustand/shallow";
import { useFetchQueries } from "@/data/query";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  getHostRuntimeStore,
  useHostRuntimeConnectionStatuses,
  useHosts,
} from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { excludesHost, hostFilter, type MessageSearchFilters } from "./filters";
import {
  copiedHosts,
  indexingProgress,
  mergeHostPages,
  messageCopyAsks,
  type HostMessagePage,
  type MessageIndexingProgress,
  type MessageMatch,
} from "./merge";

const SEARCH_DEBOUNCE_MS = 200;
/** A host that has not answered by then is named as not reached; its answer still lands later. */
const HOST_ANSWER_WAIT_MS = 2000;
const MINUTE_MS = 60_000;
const NO_MATCHES: MessageMatch[] = [];

export interface MessageSearchList {
  /** Newest match first, across every host asked. Holds the last results while a new query runs. */
  matches: MessageMatch[];
  /** A host holds more than it sent. */
  hasMore: boolean;
  /** Still searching for the current query, debounce included. */
  pending: boolean;
  /** Hosts whose chats were not searched: offline, or not answering. Names, as the user set them. */
  unreached: string[];
  /** Hosts that did not answer, searched through the copy another host keeps. Names. */
  asleep: { host: string; holder: string }[];
  /** Hosts that answered but cannot search chats until they are updated. */
  outdated: string[];
  /** Null when every asked host searched all of its chats. */
  indexing: MessageIndexingProgress | null;
}

interface SearchHost {
  serverId: string;
  label: string;
  /** Connected, and its daemon searches chats. */
  ready: boolean;
  /** Connected, and its daemon is too old to search chats. */
  outdated: boolean;
}

interface SearchHosts {
  /** The hosts the filters leave in. */
  hosts: SearchHost[];
  /** Connected hosts that keep copies of other hosts' chats, whatever the filters say. */
  holders: string[];
  labels: ReadonlyMap<string, string>;
}

function useSearchHosts(filters: MessageSearchFilters): SearchHosts {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  // COMPAT(messageSearch): added in v0.21.2, remove gate after 2027-06-11.
  // COMPAT(messageSearchCopies): fork-only.
  const capable = useSessionStore(
    useShallow((state) =>
      serverIds.map((id) => {
        const features = state.sessions[id]?.serverInfo?.features;
        if (!features) return "unknown";
        if (features.messageSearch !== true) return "no";
        return features.messageSearchCopies === true ? "copies" : "yes";
      }),
    ),
  );
  return useMemo(() => {
    const online = (serverId: string) => statuses.get(serverId) === "online";
    return {
      hosts: hosts.flatMap((host, index) => {
        if (excludesHost(filters, host.serverId)) return [];
        return [
          {
            serverId: host.serverId,
            label: host.label,
            ready: online(host.serverId) && capable[index] !== "no" && capable[index] !== "unknown",
            outdated: online(host.serverId) && capable[index] === "no",
          },
        ];
      }),
      holders: hosts
        .filter((host, index) => online(host.serverId) && capable[index] === "copies")
        .map((host) => host.serverId),
      labels: new Map(hosts.map((host) => [host.serverId, host.label])),
    };
  }, [capable, filters, hosts, statuses]);
}

/** True once the current request has waited `HOST_ANSWER_WAIT_MS`. */
function useWaitedLong(requestKey: string): boolean {
  const [waited, setWaited] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(requestKey), HOST_ANSWER_WAIT_MS);
    return () => clearTimeout(timer);
  }, [requestKey]);
  return waited === requestKey;
}

function useStableItems<T>(items: T[]): T[] {
  return useShallow((next: T[]) => next)(items);
}

/**
 * Searches the messages of every chat on every connected host that can, and merges the answers.
 * Archived chats are included unless the filters say otherwise.
 */
export function useMessageSearch(input: {
  query: string;
  filters: MessageSearchFilters;
  /** Chats each host sends at most. */
  limit: number;
  enabled: boolean;
}): MessageSearchList {
  const typed = input.query.trim();
  const query = useDebouncedValue(typed, SEARCH_DEBOUNCE_MS);
  const { hosts, holders, labels } = useSearchHosts(input.filters);
  const searching = input.enabled && query !== "";
  const asked = useMemo(
    () => (searching ? hosts.filter((host) => host.ready) : []),
    [hosts, searching],
  );
  // Rounded so a date filter does not change the request on every render.
  const now = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
  const search = (serverId: string, filter: AgentMessagesSearchFilter, sourceServerId?: string) =>
    getHostRuntimeStore()
      .getClient(serverId)
      ?.searchAgentMessages({
        query,
        filter,
        limit: input.limit,
        ...(sourceServerId ? { sourceServerId } : {}),
      }) ?? Promise.reject(new Error("Host disconnected"));
  const results = useFetchQueries(
    asked.map(({ serverId }) => {
      const filter = hostFilter(input.filters, serverId, now);
      return {
        queryKey: ["messageSearch", serverId, query, filter, input.limit],
        queryFn: async (): Promise<HostMessagePage> => ({
          serverId,
          payload: await search(serverId, filter),
        }),
        dataShape: "list" as const,
        staleTimeMs: 0,
      };
    }),
  );
  const requestKey = JSON.stringify([query, input.filters, input.limit]);
  const waitedLong = useWaitedLong(requestKey);
  const answered = asked.map((_, index) => {
    const result = results[index];
    return result?.data !== undefined && !result.isPlaceholderData;
  });
  // A host that failed, or said it cannot search, had its chats left out like one not reached.
  const failed = (index: number) =>
    Boolean(results[index]?.error) || (answered[index] && results[index]?.data?.payload.error);
  const unanswered = useStableItems(
    searching
      ? [
          ...hosts.filter((host) => !host.ready && !host.outdated),
          ...asked.filter((_, index) => (waitedLong && !answered[index]) || failed(index)),
        ].map((host) => host.serverId)
      : [],
  );
  // A host that did not answer may have left a copy of its chats on a host that did.
  const copyAsks = useMemo(() => messageCopyAsks({ unanswered, holders }), [holders, unanswered]);
  const copyResults = useFetchQueries(
    copyAsks.map(({ sourceServerId, holderServerId }) => {
      const filter = hostFilter(input.filters, sourceServerId, now);
      return {
        queryKey: ["messageSearch", holderServerId, sourceServerId, query, filter, input.limit],
        queryFn: async (): Promise<HostMessagePage> => ({
          serverId: sourceServerId,
          heldBy: holderServerId,
          payload: await search(holderServerId, filter, sourceServerId),
        }),
        dataShape: "list" as const,
        staleTimeMs: 0,
      };
    }),
  );
  const data = useStableItems([...results, ...copyResults].map((result) => result.data));
  const pages = useMemo(
    () => data.filter((page): page is HostMessagePage => page !== undefined),
    [data],
  );
  const merged = useMemo(() => mergeHostPages(pages), [pages]);
  const indexing = useMemo(() => indexingProgress(pages), [pages]);
  const copied = useMemo(() => copiedHosts(pages), [pages]);
  if (!input.enabled || !typed) {
    return {
      matches: NO_MATCHES,
      hasMore: false,
      pending: false,
      unreached: [],
      asleep: [],
      outdated: [],
      indexing: null,
    };
  }
  const label = (serverId: string) => labels.get(serverId) ?? serverId;
  const copyAnswered = copyResults.every(
    (result) => (result.data !== undefined && !result.isPlaceholderData) || result.error,
  );
  return {
    matches: merged.matches,
    hasMore: merged.hasMore,
    pending: query !== typed || answered.includes(false) || !copyAnswered,
    unreached: unanswered.filter((serverId) => !copied.has(serverId)).map(label),
    asleep: unanswered.flatMap((serverId) => {
      const holder = copied.get(serverId);
      return holder ? [{ host: label(serverId), holder: label(holder) }] : [];
    }),
    outdated: hosts.filter((host) => host.outdated).map((host) => host.label),
    indexing,
  };
}
