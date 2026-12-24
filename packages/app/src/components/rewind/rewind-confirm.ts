import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { countRunningProviderSubagents } from "@/subagents/provider-store";
import { describeBackgroundJobs } from "@/utils/archive-confirm";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import { summarizeAgentWork, type StoppedWork } from "@/workspace/archive-impact";
import type { RewindMode } from "./use-rewind-capabilities";

/**
 * The question before a rewind that stops work, or null when nothing is under way. Every mode stops
 * a running turn. Rewinding messages can also restart the provider, which ends its background jobs.
 */
export function buildRewindConfirmDialog(
  mode: RewindMode,
  work: StoppedWork,
): ConfirmDialogInput | null {
  const stopsTurn = work.runningAgentCount > 0;
  const backgroundJobCount = mode === "files" ? 0 : work.backgroundJobCount;
  if (!stopsTurn && backgroundJobCount === 0) return null;
  // A browser box shows no button names of ours, so the message carries every fact.
  const lines = [
    ...(stopsTurn ? [i18n.t("consequences.rewind.stopsAgent")] : []),
    ...describeBackgroundJobs(backgroundJobCount),
    ...(mode === "files" ? [] : [i18n.t("consequences.rewind.removesMessages")]),
    ...(mode === "conversation" ? [] : [i18n.t("consequences.rewind.restoresFiles")]),
    i18n.t("consequences.rewind.cannotUndo"),
  ];
  return {
    title: i18n.t("consequences.rewind.confirmTitle"),
    message: lines.join("\n"),
    confirmLabel: i18n.t("consequences.rewind.confirm"),
    cancelLabel: i18n.t("common.actions.cancel"),
    destructive: true,
  };
}

/** Resolves true when nothing would stop or the user agrees to it. */
export async function confirmRewind(input: {
  serverId: string | undefined;
  agentId: string | undefined;
  mode: RewindMode;
  confirm?: typeof confirmDialog;
}): Promise<boolean> {
  const { serverId, agentId, mode, confirm = confirmDialog } = input;
  if (!serverId || !agentId) return true;
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  if (!agent) return true;
  const work = summarizeAgentWork(agent, countRunningProviderSubagents(serverId, agentId));
  const dialog = buildRewindConfirmDialog(mode, work);
  return dialog === null || (await confirm(dialog));
}
