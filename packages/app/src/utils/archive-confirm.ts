import { i18n } from "@/i18n/i18next";
import { confirmDialog, type ConfirmDialogInput } from "@/utils/confirm-dialog";
import type { StoppedWork } from "@/workspace/archive-impact";

export type ArchiveConfirmSubject = "agent" | "workspace" | "finishedSubagents";

export interface ArchiveConfirmInput {
  subject: ArchiveConfirmSubject;
  /** Title of the agent or name of the workspace; blank falls back to a generic title. */
  name?: string | null;
  /** For `finishedSubagents`: how many will be archived, when the caller knows. */
  count?: number;
  /** What the archive stops, subagents included. */
  stops?: StoppedWork;
}

export function describeBackgroundJobs(count: number): string[] {
  if (count === 0) return [];
  return [
    i18n.t(count === 1 ? "consequences.backgroundJob" : "consequences.backgroundJobs", { count }),
  ];
}

/** One line for each kind of work an archive stops; none when nothing is under way. */
export function describeStoppedWork(stops: StoppedWork): string[] {
  const { runningAgentCount, backgroundJobCount } = stops;
  const lines = describeBackgroundJobs(backgroundJobCount);
  if (runningAgentCount > 0) {
    lines.unshift(
      i18n.t(
        runningAgentCount === 1
          ? "workspace.git.actions.archiveWarning.runningAgent"
          : "workspace.git.actions.archiveWarning.runningAgents",
        { count: runningAgentCount },
      ),
    );
  }
  return lines;
}

/**
 * The one confirmation every UI archive entry point shows before archiving. Archive is a soft
 * delete, so the message points at History instead of warning about data loss.
 */
export function buildArchiveConfirmDialog(input: ArchiveConfirmInput): ConfirmDialogInput {
  const name = input.name?.trim() ?? "";
  let title: string;
  if (input.subject === "finishedSubagents") {
    if (input.count === undefined) {
      title = i18n.t("archiveConfirm.finishedSubagentsTitle");
    } else {
      title = i18n.t(
        input.count === 1
          ? "archiveConfirm.finishedSubagentsCountOne"
          : "archiveConfirm.finishedSubagentsCountMany",
        { count: input.count },
      );
    }
  } else if (input.subject === "agent") {
    title = name
      ? i18n.t("archiveConfirm.agentTitle", { name })
      : i18n.t("archiveConfirm.agentTitleUnnamed");
  } else {
    title = name
      ? i18n.t("archiveConfirm.workspaceTitle", { name })
      : i18n.t("archiveConfirm.workspaceTitleUnnamed");
  }
  return {
    title,
    message: [
      ...(input.stops ? describeStoppedWork(input.stops) : []),
      i18n.t("archiveConfirm.message"),
    ].join("\n"),
    confirmLabel: i18n.t("archiveConfirm.confirm"),
    cancelLabel: i18n.t("archiveConfirm.cancel"),
    destructive: true,
  };
}

export function confirmArchive(input: ArchiveConfirmInput): Promise<boolean> {
  return confirmDialog(buildArchiveConfirmDialog(input));
}
