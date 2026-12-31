import type { TFunction } from "i18next";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { StatusBadgeVariant } from "@/components/ui/status-badge";
import type { ScheduleDerivedState } from "./schedule-derivation";

/** What a schedule's row says about how it is doing. */
export interface ScheduleStatusView {
  badge: { label: string; variant: StatusBadgeVariant };
  /** The red line under the row's words; null while the last run did not fail. */
  failure: string | null;
  /** The chat the last run worked in; null when no chat was made, or the host does not say. */
  lastRunAgentId: string | null;
}

const STATE_BADGES: Record<
  ScheduleDerivedState,
  { label: string; variant: Extract<StatusBadgeVariant, "success" | "error" | "muted"> }
> = {
  active: { label: "Active", variant: "success" },
  paused: { label: "Paused", variant: "muted" },
  expired: { label: "Expired", variant: "muted" },
  finished: { label: "Finished", variant: "muted" },
  targetGone: { label: "Target gone", variant: "error" },
};

/** States that say nothing about the last run, so "Failed" can take the badge. */
const FAILED_REPLACES: ReadonlySet<ScheduleDerivedState> = new Set(["active", "finished"]);

function firstLine(text: string | null): string | null {
  return (
    text
      ?.split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? null
  );
}

/** A schedule whose last run failed says so in red, with the reason, whatever else it is. */
export function describeScheduleStatus(input: {
  schedule: Pick<ScheduleSummary, "lastRun">;
  state: ScheduleDerivedState;
  t: TFunction;
}): ScheduleStatusView {
  const { schedule, state, t } = input;
  const lastRun = schedule.lastRun ?? null;
  const lastRunAgentId = lastRun?.agentId ?? null;
  if (lastRun?.status !== "failed") {
    return { badge: STATE_BADGES[state], failure: null, lastRunAgentId };
  }
  const reason = firstLine(lastRun.error);
  return {
    badge: FAILED_REPLACES.has(state)
      ? { label: t("schedules.failed"), variant: "error" }
      : STATE_BADGES[state],
    failure: reason
      ? t("schedules.lastRunFailed", { reason })
      : t("schedules.lastRunFailedNoReason"),
    lastRunAgentId,
  };
}
