import { useMemo } from "react";
import {
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostsOnFirstConnection,
} from "@/runtime/host-runtime";
import { hostReach, type HostReach } from "./host-reach";

/** The reach of these hosts, by server id. */
export function useHostReaches(serverIds: readonly string[]): ReadonlyMap<string, HostReach> {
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
