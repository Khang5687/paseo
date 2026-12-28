import { useMemo } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useShallow } from "zustand/shallow";
import { useHostQueries } from "@/data/host-query";
import { useHostReaches } from "@/hosts/use-host-reach";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { spendPeriodStarts, type SpendHostReport, type SpendHostStates } from "./model";

const REFRESH_MS = 60_000;

export function spendReportQueryKey(serverId: string, todayStartMs: number, weekStartMs: number) {
  return ["spend-report", serverId, todayStartMs, weekStartMs] as const;
}

async function fetchSpendReport(
  client: DaemonClient,
  serverId: string,
  todayStartMs: number,
  weekStartMs: number,
): Promise<SpendHostReport> {
  const report = await client.getSpendReport({ todayStartMs, weekStartMs });
  return { serverId, ...report };
}

/** Every host's spend report, refreshed each minute while the caller is mounted. */
export function useSpendReports(serverIds?: readonly string[]): SpendHostStates {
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
  const reaches = useHostReaches(ids);
  const { todayStartMs, weekStartMs } = spendPeriodStarts(new Date());
  const queries = useHostQueries(
    wanted.map((host, index) => ({
      serverId: host.serverId,
      queryKey: spendReportQueryKey(host.serverId, todayStartMs, weekStartMs),
      read: (client: DaemonClient) =>
        fetchSpendReport(client, host.serverId, todayStartMs, weekStartMs),
      enabled: support[index] === true,
      refetchInterval: REFRESH_MS,
      dataShape: "value" as const,
      staleTimeMs: 10_000,
    })),
  );

  return useMemo(() => {
    const reports: SpendHostReport[] = [];
    const awayHosts: string[] = [];
    const failedHosts: string[] = [];
    const unsupportedHosts: string[] = [];
    let loading = false;
    wanted.forEach((host, index) => {
      const supported = support[index];
      if (supported === null) {
        awayHosts.push(host.label);
        return;
      }
      if (!supported) {
        unsupportedHosts.push(host.label);
        return;
      }
      const query = queries[index];
      if (query?.data) reports.push(query.data);
      else if (query?.isError) failedHosts.push(host.label);
      else if (reaches.get(host.serverId) === "away") awayHosts.push(host.label);
      else loading = true;
    });
    return { reports, loading, awayHosts, failedHosts, unsupportedHosts };
  }, [queries, reaches, support, wanted]);
}
