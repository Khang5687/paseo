import { useEffect, useMemo, useState } from "react";
import { useAppVisible } from "@/hooks/use-app-visible";
import {
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostsOnFirstConnection,
} from "@/runtime/host-runtime";
import { AWAY_AFTER_MS, hostReach, type HostReach } from "./host-reach";

type HostReaches = ReadonlyMap<string, HostReach>;

const NO_HOSTS: ReadonlySet<string> = new Set();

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
  const [seen, setSeen] = useState(now);
  const [dropped, setDropped] = useState(NO_HOSTS);
  if (seen !== now) {
    setSeen(now);
    setDropped(justDropped({ before: seen, now, dropped }));
  }
  // Time in the background does not count: the app is only trying again once he is back.
  const isVisible = useAppVisible();
  useEffect(() => {
    if (dropped.size === 0 || !isVisible) return;
    const timer = setTimeout(() => setDropped(NO_HOSTS), AWAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [dropped, isVisible]);
  return useMemo(
    () =>
      dropped.size === 0
        ? now
        : new Map([...now].map(([id, reach]) => [id, dropped.has(id) ? "here" : reach])),
    [dropped, now],
  );
}

function justDropped(input: {
  before: HostReaches;
  now: HostReaches;
  dropped: ReadonlySet<string>;
}): ReadonlySet<string> {
  const { before, now, dropped } = input;
  const ids = [...now.keys()].filter(
    (id) => now.get(id) === "away" && (before.get(id) === "here" || dropped.has(id)),
  );
  return ids.length === 0 ? NO_HOSTS : new Set(ids);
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
