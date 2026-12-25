import type { PaseoAgentBackgroundWorkItem } from "@getpaseo/client";
import { i18n } from "@/i18n/i18next";

// Fork-only: how a script job (a fork build an agent started) reads in its chat. The daemon sends
// the estimate; everything here is arithmetic on it. See docs/script-jobs.md.

export type ScriptJobItem = PaseoAgentBackgroundWorkItem & {
  job: NonNullable<PaseoAgentBackgroundWorkItem["job"]>;
};

export function isScriptJobItem(item: PaseoAgentBackgroundWorkItem): item is ScriptJobItem {
  return item.kind === "script-job" && item.job !== undefined;
}

export interface ScriptJobProgress {
  state: "running" | "ok" | "failed";
  /** How full the bar is, 0 to 1. Null while running without an estimate: no bar, a count-up. */
  fraction: number | null;
  /** Past the estimate: the bar turns striped and the label says "longer than usual". */
  slow: boolean;
  /** "about 12 min left", "running 12 min", "longer than usual · 92 min", "done · 84 min". */
  label: string;
}

const MINUTE_MS = 60_000;

/** Whole minutes gone by, as the timers count them, so the words and the timer agree. */
function minutes(ms: number): number | "<1" {
  return ms < MINUTE_MS ? "<1" : Math.floor(ms / MINUTE_MS);
}

export function scriptJobProgress(
  item: Pick<ScriptJobItem, "startedAt" | "job">,
  now: number,
): ScriptJobProgress {
  const startedAt = Date.parse(item.startedAt);
  const { job } = item;
  if (job.status !== "running") {
    const endedAt = job.endedAt ? Date.parse(job.endedAt) : now;
    const state = job.status === "ok" ? "ok" : "failed";
    return {
      state,
      fraction: 1,
      slow: false,
      label: i18n.t(state === "ok" ? "message.scriptJobs.done" : "message.scriptJobs.failed", {
        minutes: minutes(endedAt - startedAt),
      }),
    };
  }
  const elapsed = Math.max(0, now - startedAt);
  const estimate = job.estimateMs;
  if (estimate === undefined || estimate <= 0) {
    return {
      state: "running",
      fraction: null,
      slow: false,
      label: i18n.t("message.scriptJobs.running", { minutes: minutes(elapsed) }),
    };
  }
  if (elapsed >= estimate) {
    return {
      state: "running",
      fraction: 1,
      slow: true,
      label: i18n.t("message.scriptJobs.slow", { minutes: minutes(elapsed) }),
    };
  }
  return {
    state: "running",
    fraction: elapsed / estimate,
    slow: false,
    label: i18n.t("message.scriptJobs.left", {
      minutes: Math.max(1, Math.ceil((estimate - elapsed) / MINUTE_MS)),
    }),
  };
}

/** "3 of 7 steps": the agent's own to-do list, never a time guess (docs/script-jobs.md). */
export function formatTodoSteps(progress: { completed: number; total: number }): string {
  return i18n.t("message.scriptJobs.steps", {
    completed: progress.completed,
    total: progress.total,
  });
}
