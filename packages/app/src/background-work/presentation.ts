import type { AgentBackgroundWorkSummary } from "@getpaseo/protocol/messages";
import { countedBackgroundWork } from "@getpaseo/protocol/agent-state-bucket";
import { i18n } from "@/i18n/i18next";
import { formatResetTime } from "@/usage/format";

/** Heartbeats have their own pill: the agent is not doing them between runs. */
export function listedBackgroundWork<T extends { kind: string }>(items: readonly T[]): T[] {
  return items.filter((item) => item.kind !== "heartbeat");
}

/**
 * What the pill counts. The agent's summary cannot tell a heartbeat from a PR watch, so only the
 * list can leave heartbeats out. Until it arrives, count running work, which never includes one.
 * If it fails, count everything so the pill and its Retry stay reachable.
 */
export function backgroundWorkCount({
  listed,
  status,
  summary,
}: {
  listed: readonly unknown[] | null;
  status: "loading" | "stale" | "ready" | "error";
  summary: AgentBackgroundWorkSummary | undefined;
}): number {
  if (listed) return listed.length;
  return status === "error" ? (summary?.count ?? 0) : countedBackgroundWork(summary);
}

export function backgroundWorkText(
  item: { description: string | null; command?: string },
  kind: string,
): { title: string; command: string | null } {
  const title = item.description ?? item.command ?? kind;
  return { title, command: item.command && item.command !== title ? item.command : null };
}

/** "next Sat 09:00": a clock time today, a weekday this week, a date after that. */
export function formatNextRunLabel(iso: string, now = Date.now()): string {
  const time = formatResetTime(iso, now);
  return time
    ? i18n.t("message.backgroundWork.nextRun", { time })
    : i18n.t("message.backgroundWork.nextRunDue");
}

/** How much of a job's name fits in a one-line pill or footer; their panels carry all of it. */
export const WAITING_SHORT_TITLE_CHARS = 32;

/**
 * "Waiting: fork build". A provider that names no job still gets a noun, never a bare word.
 * `maxChars` cuts a long command for places that cannot ellipsize it themselves.
 */
export function formatWaitingLabel(title: string, maxChars?: number): string {
  const job =
    maxChars !== undefined && title.length > maxChars ? `${title.slice(0, maxChars - 1)}…` : title;
  return i18n.t("message.backgroundWork.waitingOn", {
    job: job || i18n.t("message.backgroundWork.unnamedJob"),
  });
}

export interface BackgroundWorkTally {
  /** Work that is doing something now: shells and monitors. Watches are listed, not counted. */
  running: number;
  /** Work that waits for a time (heartbeats). It never shows the running ring. */
  scheduled: number;
  /** Watches: listed, neither running nor waiting for a time. */
  idle: number;
  /** The earliest scheduled run, when there is scheduled work. */
  nextRunAt: string | null;
}

/**
 * Splits an agent's listed background work (heartbeats left out, see `listedBackgroundWork`) into
 * what runs now and what waits for a time. The live list
 * decides once it has loaded; until then the agent summary stands in. Whatever it does not count
 * as running is idle daemon work, and it is called scheduled only when the summary names a next run.
 */
export function tallyBackgroundWork(
  items: readonly { nextRunAt?: string; idle?: boolean }[] | null,
  summary: AgentBackgroundWorkSummary,
): BackgroundWorkTally {
  if (items) {
    let nextRunAt: string | null = null;
    let scheduled = 0;
    let idle = 0;
    for (const item of items) {
      if (!item.nextRunAt) {
        if (item.idle) idle++;
        continue;
      }
      scheduled++;
      if (!nextRunAt || Date.parse(item.nextRunAt) < Date.parse(nextRunAt)) {
        nextRunAt = item.nextRunAt;
      }
    }
    return { running: items.length - scheduled - idle, scheduled, idle, nextRunAt };
  }
  const running = summary.runningCount ?? summary.count;
  // Heartbeats have their own pill. A daemon that counts them names them, and its `nextRunAt`
  // may be theirs, so what is left is idle; an older one leaves them in as scheduled work.
  const rest = summary.count - running - (summary.heartbeatCount ?? 0);
  if (!summary.nextRunAt || summary.heartbeatCount) {
    return { running, scheduled: 0, idle: rest, nextRunAt: null };
  }
  return { running, scheduled: rest, idle: 0, nextRunAt: summary.nextRunAt };
}
