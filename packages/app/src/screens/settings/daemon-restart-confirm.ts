import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { countRunningProviderSubagents } from "@/subagents/provider-store";
import { describeBackgroundJobs } from "@/utils/archive-confirm";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { summarizeAgentWork, type StoppedWork } from "@/workspace/archive-impact";

export interface DaemonRestartImpact extends StoppedWork {
  /** Whether the host tells the agents it cut off to go on; null while its setting is unknown. */
  resumesAgents: boolean | null;
}

/** Everything under way on a host. All of it ends with the daemon process. */
export function getHostRunningWork(serverId: string): StoppedWork {
  const total: StoppedWork = { runningAgentCount: 0, backgroundJobCount: 0 };
  for (const agent of useSessionStore.getState().sessions[serverId]?.agents.values() ?? []) {
    if (agent.archivedAt != null) continue;
    const work = summarizeAgentWork(agent, countRunningProviderSubagents(serverId, agent.id));
    total.runningAgentCount += work.runningAgentCount;
    total.backgroundJobCount += work.backgroundJobCount;
  }
  return total;
}

function describeRestartImpact(impact: DaemonRestartImpact): string[] {
  const { runningAgentCount: count, backgroundJobCount, resumesAgents } = impact;
  const backgroundJobs = describeBackgroundJobs(backgroundJobCount);
  if (count === 0) return [i18n.t("consequences.restart.nobodyWorks"), ...backgroundJobs];
  const lines = [
    i18n.t(count === 1 ? "consequences.restart.stopsAgent" : "consequences.restart.stopsAgents", {
      count,
    }),
  ];
  if (resumesAgents !== null) {
    lines.push(
      i18n.t(resumesAgents ? "consequences.restart.goesOn" : "consequences.restart.staysStopped"),
    );
  }
  return [...lines, ...backgroundJobs];
}

export function buildRestartConfirmDialog(input: {
  hostName: string;
  impact: DaemonRestartImpact;
  /** The button the user pressed also closes the terminals. */
  killTerminals: boolean;
  /** False on an older host, whose terminals end with every restart. */
  terminalsSurviveRestart: boolean;
}): ConfirmDialogInput {
  const { hostName, impact, killTerminals, terminalsSurviveRestart } = input;
  let confirmLabel = i18n.t("settings.host.daemon.restart.confirm");
  if (killTerminals) confirmLabel = i18n.t("settings.host.daemon.restart.closeTerminals");
  else if (impact.runningAgentCount > 0) confirmLabel = i18n.t("consequences.restart.confirm");
  return {
    title: i18n.t("settings.host.daemon.restart.confirmTitle", { name: hostName }),
    message: [
      ...describeRestartImpact(impact),
      ...(killTerminals || !terminalsSurviveRestart
        ? [i18n.t("consequences.restart.closesTerminals")]
        : []),
    ].join("\n"),
    confirmLabel,
    cancelLabel: i18n.t("common.actions.cancel"),
    destructive: true,
  };
}

export function buildUpdateConfirmDialog(input: {
  hostName: string;
  impact: DaemonRestartImpact;
}): ConfirmDialogInput {
  return {
    title: i18n.t("settings.host.daemon.update.confirmTitle", { name: input.hostName }),
    message: [
      i18n.t("settings.host.daemon.update.confirmMessage"),
      ...describeRestartImpact(input.impact),
    ].join("\n"),
    confirmLabel: i18n.t("settings.host.daemon.update.confirm"),
    cancelLabel: i18n.t("common.actions.cancel"),
    destructive: false,
  };
}
