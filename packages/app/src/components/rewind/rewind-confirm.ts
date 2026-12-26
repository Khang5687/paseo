import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { countRunningProviderSubagents } from "@/subagents/provider-store";
import { describeBackgroundJobs } from "@/utils/archive-confirm";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import { summarizeAgentWork, type StoppedWork } from "@/workspace/archive-impact";
import type { RewindMode } from "./use-rewind-capabilities";

/**
 * The question before a rewind, or null when it needs none: nothing is under way and `description`
 * is absent. Every mode stops a running turn. Rewinding messages can also restart the provider,
 * which ends its background jobs.
 */
export function buildRewindConfirmDialog(
  mode: RewindMode,
  work: StoppedWork,
  description?: string,
): ConfirmDialogInput | null {
  const stopsTurn = work.runningAgentCount > 0;
  const backgroundJobCount = mode === "files" ? 0 : work.backgroundJobCount;
  const stopsWork = stopsTurn || backgroundJobCount > 0;
  if (!stopsWork && description === undefined) return null;
  const effect =
    description === undefined
      ? [
          ...(mode === "files" ? [] : [i18n.t("consequences.rewind.removesMessages")]),
          ...(mode === "conversation" ? [] : [i18n.t("consequences.rewind.restoresFiles")]),
          i18n.t("consequences.rewind.cannotUndo"),
        ]
      : [description];
  // A browser box shows no button names of ours, so the message carries every fact.
  const lines = [
    ...(stopsTurn ? [i18n.t("consequences.rewind.stopsAgent")] : []),
    ...describeBackgroundJobs(backgroundJobCount),
    ...effect,
  ];
  return {
    title: i18n.t(stopsWork ? "consequences.rewind.confirmTitle" : "consequences.rewind.askTitle"),
    message: lines.join("\n"),
    confirmLabel: i18n.t(stopsWork ? "consequences.rewind.confirm" : "consequences.rewind.ask"),
    cancelLabel: i18n.t("common.actions.cancel"),
    destructive: true,
  };
}

function readAgentWork(serverId: string | undefined, agentId: string | undefined): StoppedWork {
  const session = serverId ? useSessionStore.getState().sessions[serverId] : undefined;
  const agent = agentId
    ? (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))
    : undefined;
  if (!serverId || !agentId || !agent) return { runningAgentCount: 0, backgroundJobCount: 0 };
  return summarizeAgentWork(agent, countRunningProviderSubagents(serverId, agentId));
}

/** Resolves true when no question is needed or the user says yes. A `description` always asks. */
export async function confirmRewind(input: {
  serverId: string | undefined;
  agentId: string | undefined;
  mode: RewindMode;
  description?: string;
}): Promise<boolean> {
  const work = readAgentWork(input.serverId, input.agentId);
  const dialog = buildRewindConfirmDialog(input.mode, work, input.description);
  return dialog === null || (await confirmDialog(dialog));
}
