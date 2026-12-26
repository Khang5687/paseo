import { useFetchQueries } from "@/data/query";
import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { hostSupportsFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { spendPeriodStarts, type SpendHostReport } from "./model";

const REFRESH_MS = 60_000;

export function spendReportQueryKey(serverId: string, todayStartMs: number, weekStartMs: number) {
  return ["spend-report", serverId, todayStartMs, weekStartMs] as const;
}

async function fetchSpendReport(
  serverId: string,
  todayStartMs: number,
  weekStartMs: number,
): Promise<SpendHostReport> {
  const client = getHostRuntimeStore().getClient(serverId);
  // The page shows this host as failed; the message itself is never shown.
  if (!client) throw new Error(`No connection to ${serverId}`);
  const report = await client.getSpendReport({ todayStartMs, weekStartMs });
  return { serverId, ...report };
}

export interface SpendReports {
  reports: SpendHostReport[];
  loading: boolean;
  /** Hosts that answered with an error, by label. */
  failedHosts: string[];
  /** Hosts whose daemon is too old for spend, by label. */
  unsupportedHosts: string[];
}

/** Every host's spend report, refreshed each minute while the caller is mounted. */
export function useSpendReports(serverIds?: readonly string[]): SpendReports {
  const hosts = useHosts();
  const wanted = useMemo(
    () => (serverIds ? hosts.filter((host) => serverIds.includes(host.serverId)) : hosts),
    [hosts, serverIds],
  );
  const ids = useMemo(() => wanted.map((host) => host.serverId), [wanted]);
  // Null while the host's info is unknown (never connected): not counted as too old.
  const support = useSessionStore(
    useShallow((state) =>
      ids.map((serverId) => {
        const serverInfo = state.sessions[serverId]?.serverInfo;
        return serverInfo ? hostSupportsFeature(serverInfo, "spend") : null;
      }),
    ),
  );
  const { todayStartMs, weekStartMs } = spendPeriodStarts(new Date());
  const queries = useFetchQueries(
    wanted.map((host, index) => ({
      queryKey: spendReportQueryKey(host.serverId, todayStartMs, weekStartMs),
      queryFn: () => fetchSpendReport(host.serverId, todayStartMs, weekStartMs),
      enabled: support[index] === true,
      refetchInterval: REFRESH_MS,
      dataShape: "value" as const,
      staleTimeMs: 10_000,
    })),
  );

  return useMemo(() => {
    const reports: SpendHostReport[] = [];
    const failedHosts: string[] = [];
    const unsupportedHosts: string[] = [];
    let loading = false;
    wanted.forEach((host, index) => {
      const supported = support[index];
      if (supported === null) return;
      if (!supported) {
        unsupportedHosts.push(host.label);
        return;
      }
      const query = queries[index];
      if (query?.data) reports.push(query.data);
      else if (query?.isError) failedHosts.push(host.label);
      else loading = true;
    });
    return { reports, loading, failedHosts, unsupportedHosts };
  }, [queries, support, wanted]);
}
