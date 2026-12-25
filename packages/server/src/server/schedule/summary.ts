import type {
  ScheduleLastRun,
  ScheduleRun,
  ScheduleSummary,
  StoredSchedule,
} from "@getpaseo/protocol/schedule/types";

/** The run that ended last. A run going on now says nothing yet, so the one before it counts. */
function lastEndedRun(runs: readonly ScheduleRun[]): ScheduleLastRun | null {
  let last: ScheduleRun | null = null;
  for (const run of runs) {
    if (run.status === "running") continue;
    if (last === null || (run.endedAt ?? "") >= (last.endedAt ?? "")) last = run;
  }
  if (last === null) return null;
  const { id, endedAt, status, agentId, workspaceId, error } = last;
  return { id, endedAt, status, agentId, workspaceId, error };
}

/** A schedule as lists show it: no run history, but how its last run went. */
export function summarizeSchedule(schedule: StoredSchedule): ScheduleSummary {
  const { runs, ...summary } = schedule;
  return { ...summary, lastRun: lastEndedRun(runs) };
}
