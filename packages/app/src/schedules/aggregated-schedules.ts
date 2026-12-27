import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { HostReach } from "@/hosts/host-reach";

export const schedulesQueryBaseKey = ["schedules"] as const;

/** One cached list per host, shared by every view that shows that host's schedules. */
export function hostSchedulesQueryKey(serverId: string) {
  return [...schedulesQueryBaseKey, serverId] as const;
}

export async function readHostSchedules(
  client: Pick<DaemonClient, "scheduleList">,
): Promise<ScheduleSummary[]> {
  const payload = await client.scheduleList();
  if (payload.error) throw new Error(payload.error);
  return payload.schedules;
}

export interface ScheduleHostInput {
  serverId: string;
  serverName: string;
}

/** A schedule tagged with the host it came from, so the flat list can render a
 * per-row host label and scope mutations without host sections. */
export interface AggregatedSchedule extends ScheduleSummary {
  serverId: string;
  serverName: string;
}

export interface ScheduleHostWarning extends ScheduleHostInput {
  reason: "connecting" | "request-failed";
}

export type AggregateLoadState<T> =
  | { status: "loading" }
  /** Every host is away, so there is nothing to say about what they hold. */
  | { status: "away" }
  | { status: "loaded"; data: T[] };

export interface HostScheduleList extends ScheduleHostInput {
  reach: HostReach;
  /** The host's last answer, kept while it is away. Undefined until it has answered once. */
  schedules: readonly ScheduleSummary[] | undefined;
  /** The last read of this host failed. */
  failed: boolean;
}

export interface AggregatedScheduleList {
  loadState: AggregateLoadState<AggregatedSchedule>;
  hostWarnings: ScheduleHostWarning[];
  /** Every host that could be asked failed to answer. */
  isError: boolean;
}

/**
 * Every host's schedules as one flat list. A host that is away still contributes its last answer;
 * the screen names it as away. A host on its first connection with no answer yet, or that failed to
 * answer, is named in a warning.
 */
export function aggregateSchedules(hosts: readonly HostScheduleList[]): AggregatedScheduleList {
  const here = hosts.filter((host) => host.reach === "here");
  const isError = here.length > 0 && here.every((host) => host.failed);
  const loadState = resolveLoadState(hosts, isError);
  const hostWarnings = loadState.status === "loaded" ? hosts.flatMap(warningFor) : [];
  return { loadState, hostWarnings, isError };
}

function resolveLoadState(
  hosts: readonly HostScheduleList[],
  isError: boolean,
): AggregateLoadState<AggregatedSchedule> {
  const data = hosts.flatMap(({ serverId, serverName, schedules = [] }) =>
    schedules.map((schedule) => ({ ...schedule, serverId, serverName })),
  );
  if (data.length > 0) return { status: "loaded", data };

  // An empty list is only the answer once no host that is here still owes one.
  if (hosts.some((host) => host.reach === "here" && !host.schedules && !host.failed)) {
    return { status: "loading" };
  }
  if (hosts.some((host) => host.schedules)) return { status: "loaded", data };
  // With nothing to show, the screen's full error takes over from the list.
  if (isError || hosts.some((host) => host.reach === "opening")) return { status: "loading" };
  return hosts.length > 0 ? { status: "away" } : { status: "loaded", data };
}

function warningFor(host: HostScheduleList): ScheduleHostWarning[] {
  const { serverId, serverName } = host;
  if (host.reach === "here" && host.failed) {
    return [{ serverId, serverName, reason: "request-failed" }];
  }
  if (host.reach === "opening" && host.schedules === undefined) {
    return [{ serverId, serverName, reason: "connecting" }];
  }
  return [];
}
