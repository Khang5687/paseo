import type {
  WorkspaceArchiveHandoverChoice,
  WorkspaceOpenWorkChat,
} from "@getpaseo/protocol/messages";
import type { ToastApi } from "@/components/toast-host";
import { i18n } from "@/i18n/i18next";
import { useSessionStore } from "@/stores/session-store";
import { askSaveBeforeArchive, supportsSaveBeforeArchive } from "./ask";

export interface SaveBeforeArchiveClient {
  getWorkspaceOpenWork: (
    workspaceIds: string[],
  ) => Promise<Array<{ workspaceId: string; chats: WorkspaceOpenWorkChat[] }>>;
  saveAndArchiveWorkspaces: (
    workspaceIds: string[],
    handovers?: WorkspaceArchiveHandoverChoice[],
  ) => Promise<string[]>;
}

/**
 * - `confirm`: nothing open; archive asks as before.
 * - `archive-now`: you chose "Archive now" (or pressed it after a failed save); skip the plain
 *   confirmation, keep the dirty-worktree warning.
 * - `stop`: cancelled, the host took over the save, or the check failed (already toasted).
 */
export type SaveBeforeArchiveStep = "confirm" | "archive-now" | "stop";

/** The single-workspace archive's "save it first?" step (docs/save-before-archive.md). */
export async function checkSaveBeforeArchive(input: {
  serverId: string;
  workspaceId: string;
  name: string;
  client: SaveBeforeArchiveClient;
  toast: ToastApi;
  onAwaitingConfirmation: () => void;
}): Promise<SaveBeforeArchiveStep> {
  const { serverId, workspaceId, name, client, toast } = input;
  const save = useSessionStore
    .getState()
    .sessions[serverId]?.workspaces.get(workspaceId)?.archiveSave;
  if (save?.status === "saving") {
    toast.show(
      save.handover
        ? i18n.t("saveBeforeArchive.stillHandingOver", { name })
        : i18n.t("saveBeforeArchive.stillSaving", { name }),
    );
    return "stop";
  }
  // A handover that failed asks again: another chat may take over, or nothing is open any more.
  if (save?.status === "failed" && !save.handover) return "archive-now";
  if (!supportsSaveBeforeArchive(serverId)) return "confirm";

  let chats: WorkspaceOpenWorkChat[];
  try {
    const [open] = await client.getWorkspaceOpenWork([workspaceId]);
    chats = open?.chats ?? [];
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
    );
    return "stop";
  }
  if (chats.length === 0) return "confirm";

  input.onAwaitingConfirmation();
  const choice = await askSaveBeforeArchive({
    workspaces: [{ serverId, workspaceId, name, chats }],
    archiving: [{ serverId, workspaceId }],
  });
  if (choice === "now") return "archive-now";
  if (choice) {
    try {
      await client.saveAndArchiveWorkspaces([workspaceId], choice.handovers);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
      );
    }
  }
  return "stop";
}
