import { useMemo, useSyncExternalStore } from "react";
import {
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostsOnFirstConnection,
} from "@/runtime/host-runtime";
import { getDroppedHosts, subscribeToDroppedHosts } from "./dropped-hosts";
import { hostReach, type HostReach } from "./host-reach";

type HostReaches = ReadonlyMap<string, HostReach>;

/** The reach of these hosts this moment, by server id. For what a page says, `useHostReaches`. */
export function useHostReachesNow(serverIds: readonly string[]): HostReaches {
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const connectingFirst = useHostsOnFirstConnection(serverIds);
  return useMemo(
    () =>
      new Map(
        serverIds.map((serverId) => [
          serverId,
          hostReach({
            status: statuses.get(serverId) ?? "connecting",
            connectingFirst: connectingFirst.has(serverId),
          }),
        ]),
      ),
    [connectingFirst, serverIds, statuses],
  );
}

/** The reach of these hosts; one that just dropped still counts as here for `AWAY_AFTER_MS`. */
export function useHostReaches(serverIds: readonly string[]): HostReaches {
  const now = useHostReachesNow(serverIds);
  const dropped = useSyncExternalStore(subscribeToDroppedHosts, getDroppedHosts, getDroppedHosts);
  return useMemo(
    () =>
      dropped.size === 0
        ? now
        : new Map(
            [...now].map(([id, reach]) => [
              id,
              reach === "away" && dropped.has(id) ? "here" : reach,
            ]),
          ),
    [dropped, now],
  );
}

/** The names of the hosts that are away, in host order. `only` looks at one host. */
export function useAwayHosts(only?: string): readonly string[] {
  const hosts = useHosts();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const reaches = useHostReaches(serverIds);
  return useMemo(
    () =>
      hosts
        .filter(({ serverId }) => only === undefined || serverId === only)
        .filter(({ serverId }) => reaches.get(serverId) === "away")
        .map((host) => host.label),
    [hosts, only, reaches],
  );
}
