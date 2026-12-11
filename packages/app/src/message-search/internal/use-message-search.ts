import { useEffect, useMemo, useState } from "react";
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
  indexingProgress,
  mergeHostPages,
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

function useSearchHosts(filters: MessageSearchFilters): SearchHost[] {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  // COMPAT(messageSearch): added in v0.21.2, remove gate after 2027-06-11.
  const capable = useSessionStore(
    useShallow((state) =>
      serverIds.map((id) => {
        const features = state.sessions[id]?.serverInfo?.features;
        if (!features) return "unknown";
        return features.messageSearch === true ? "yes" : "no";
      }),
    ),
  );
  return useMemo(
    () =>
      hosts.flatMap((host, index) => {
        if (excludesHost(filters, host.serverId)) return [];
        const online = statuses.get(host.serverId) === "online";
        return [
          {
            serverId: host.serverId,
            label: host.label,
            ready: online && capable[index] === "yes",
            outdated: online && capable[index] === "no",
          },
        ];
      }),
    [capable, filters, hosts, statuses],
  );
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
  const hosts = useSearchHosts(input.filters);
  const asked = useMemo(
    () => (input.enabled && query ? hosts.filter((host) => host.ready) : []),
    [hosts, input.enabled, query],
  );
  // Rounded so a date filter does not change the request on every render.
  const now = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS;
  const results = useFetchQueries(
    asked.map(({ serverId }) => {
      const filter = hostFilter(input.filters, serverId, now);
      return {
        queryKey: ["messageSearch", serverId, query, filter, input.limit],
        queryFn: async (): Promise<HostMessagePage> => {
          const client = getHostRuntimeStore().getClient(serverId);
          if (!client) throw new Error("Host disconnected");
          return {
            serverId,
            payload: await client.searchAgentMessages({ query, filter, limit: input.limit }),
          };
        },
        dataShape: "list" as const,
        staleTimeMs: 0,
      };
    }),
  );
  const requestKey = JSON.stringify([query, input.filters, input.limit]);
  const waitedLong = useWaitedLong(requestKey);
  const data = useStableItems(results.map((result) => result.data));
  const pages = useMemo(
    () => data.filter((page): page is HostMessagePage => page !== undefined),
    [data],
  );
  const merged = useMemo(() => mergeHostPages(pages), [pages]);
  const indexing = useMemo(() => indexingProgress(pages), [pages]);
  if (!input.enabled || !typed) {
    return {
      matches: NO_MATCHES,
      hasMore: false,
      pending: false,
      unreached: [],
      outdated: [],
      indexing: null,
    };
  }
  const answered = asked.map((_, index) => {
    const result = results[index];
    return result?.data !== undefined && !result.isPlaceholderData;
  });
  // A host that failed, or said it cannot search, had its chats left out like one not reached.
  const failed = (index: number) =>
    Boolean(results[index]?.error) || (answered[index] && results[index]?.data?.payload.error);
  const unreached = [
    ...hosts.filter((host) => !host.ready && !host.outdated).map((host) => host.label),
    ...asked
      .filter((_, index) => (waitedLong && !answered[index]) || failed(index))
      .map((host) => host.label),
  ];
  return {
    matches: merged.matches,
    hasMore: merged.hasMore,
    pending: query !== typed || answered.includes(false),
    unreached,
    outdated: hosts.filter((host) => host.outdated).map((host) => host.label),
    indexing,
  };
}
