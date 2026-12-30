import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceArchiveWarning } from "@getpaseo/protocol/messages";
import type { ToastApi } from "@/components/toast-host";
import { hostAwayText } from "@/hosts/use-say-host-away";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import {
  buildWorktreeArchiveConfirmationMessage,
  confirmRiskyWorktreeArchive,
  createWorktreeArchiveWarningLabels,
  readWorktreeArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import { i18n } from "@/i18n/i18next";
import { confirmArchive } from "@/utils/archive-confirm";
import type { WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { getCurrentWorkspaceArchiveImpact } from "@/workspace/archive-impact";
import {
  archiveWorkspaceWithUndo,
  presentWorkspaceDirectoryLeftBehindNotice,
  supportsWorkspaceArchiveUndo,
} from "@/workspace/archive-undo";
import { parseWorkspaceRef } from "@/workspace/ref";
import {
  confirmWorkspaceArchiveWarnings,
  describeWorkspaceArchiveWarning,
  inspectWorkspaceArchiveWarnings,
  supportsWorkspaceArchiveWarnings,
} from "@/workspace/archive-warnings";
import {
  archiveWorkspaceOptimistically,
  isWorkspaceArchiveAttemptPending,
  isWorkspaceArchiveIndicatorVisible,
  runWorkspaceArchiveAttempt,
  subscribeWorkspaceArchiveAttempts,
  WorkspaceArchiveBlockedError,
  type WorkspaceArchiveConfirmContext,
  type WorkspaceArchiveTarget,
} from "@/workspace/workspace-archive";
import { checkSaveBeforeArchive } from "@/workspace/save-before-archive";

function purgeArchivedWorkspaceState(input: { serverId: string; workspaceId: string }): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey(input);
  if (workspaceKey) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
}

export interface ArchiveWorkspaceInput {
  serverId: string;
  workspaceId: string;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  workspaceDirectory: string;
  name: string;
  /** Labels the warning's line counts. Whether to warn comes from the host's git state. */
  diffStat?: { additions: number; deletions: number } | null;
  warningLabels?: WorktreeArchiveWarningLabels;
  /** Runs once the archive starts, with the workspace being archived. */
  onArchiveStarted: (workspace: WorkspaceArchiveTarget) => void;
  onSetHiding?: (hiding: boolean) => void;
}

export interface WorkspaceArchiveController {
  archive: () => void;
  /** True from the press until the archive starts or you cancel it, wherever it was pressed. */
  isConfirming: boolean;
  /** True only after a brief delay while waiting on the host's pre-archive check. */
  isShowingArchiveIndicator: boolean;
}

/** One press of Archive, with everything the archive needs from the screen that pressed it. */
interface WorkspaceArchiveRequest extends Omit<ArchiveWorkspaceInput, "warningLabels"> {
  warningLabels: WorktreeArchiveWarningLabels;
  toast: ToastApi;
}

type ConfirmArchive = (
  context: WorkspaceArchiveConfirmContext,
) => Promise<{ force: boolean } | null>;

/** The warning step found nothing to warn about; the plain confirmation decides. */
const NOTHING_TO_WARN = "nothing-to-warn";
type WarningCheck = { force: boolean } | null | typeof NOTHING_TO_WARN;
type CheckArchiveWarnings = (
  request: WorkspaceArchiveRequest,
  context: WorkspaceArchiveConfirmContext,
) => Promise<WarningCheck>;

function reportArchiveError(request: WorkspaceArchiveRequest, error: unknown): void {
  request.toast.error(
    error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
  );
}

/** Lists the host's warnings. Confirming archives anyway, with `force`. */
async function confirmHostWarnings(
  request: WorkspaceArchiveRequest,
  warnings: readonly WorkspaceArchiveWarning[],
  context: WorkspaceArchiveConfirmContext,
): Promise<WarningCheck> {
  if (warnings.length === 0) {
    return NOTHING_TO_WARN;
  }
  const confirmed = await confirmWorkspaceArchiveWarnings(
    {
      totalCount: 1,
      workspaces: [
        { workspaceName: request.name, reasons: warnings.map(describeWorkspaceArchiveWarning) },
      ],
    },
    { onPromptOpen: context.onAwaitingConfirmation },
  );
  return confirmed ? { force: true } : null;
}

/** Asks the host what archiving would lose, then lists it. */
async function inspectAndConfirm(
  request: WorkspaceArchiveRequest,
  context: WorkspaceArchiveConfirmContext,
): Promise<WarningCheck> {
  const client = getHostRuntimeStore().getClient(request.serverId);
  if (!client?.isConnected) {
    request.toast.error(hostAwayText(i18n.t, request.serverId));
    return null;
  }
  let warnings: WorkspaceArchiveWarning[];
  try {
    const warningsByWorkspaceId = await inspectWorkspaceArchiveWarnings(client, [
      request.workspaceId,
    ]);
    warnings = warningsByWorkspaceId.get(request.workspaceId) ?? [];
  } catch (error) {
    reportArchiveError(request, error);
    return null;
  }
  return confirmHostWarnings(request, warnings, context);
}

/**
 * COMPAT(workspaceArchiveWarnings): hosts before v0.22.0 do not check archives. The app reads the
 * worktree's git status and the running agents itself, and forces only a dirty worktree.
 * Remove after 2027-06-15.
 */
async function confirmWithClientChecks(
  request: WorkspaceArchiveRequest,
  context: WorkspaceArchiveConfirmContext,
): Promise<WarningCheck> {
  const { runningAgentCount } = getCurrentWorkspaceArchiveImpact(request);
  if (request.workspaceKind !== "worktree") {
    if (runningAgentCount === 0) {
      return NOTHING_TO_WARN;
    }
    const confirmed = await confirmRiskyWorktreeArchive(
      { workspaceName: request.name, runningAgentCount },
      request.warningLabels,
      { onPromptOpen: context.onAwaitingConfirmation },
    );
    return confirmed ? { force: false } : null;
  }
  const client = getHostRuntimeStore().getClient(request.serverId);
  if (!client?.isConnected) {
    request.toast.error(hostAwayText(i18n.t, request.serverId));
    return null;
  }
  const risk = await readWorktreeArchiveRisk(client, request.workspaceDirectory).catch(
    (error: unknown) => {
      reportArchiveError(request, error);
      return null;
    },
  );
  if (!risk) {
    return null;
  }
  const confirmation = {
    workspaceName: request.name,
    diffStat: request.diffStat,
    ...risk,
    ...(runningAgentCount > 0 ? { runningAgentCount } : {}),
  };
  if (buildWorktreeArchiveConfirmationMessage(confirmation, request.warningLabels) === null) {
    return NOTHING_TO_WARN;
  }
  const confirmed = await confirmRiskyWorktreeArchive(confirmation, request.warningLabels, {
    onPromptOpen: context.onAwaitingConfirmation,
  });
  return confirmed ? { force: risk.isDirty === true } : null;
}

/**
 * Every archive asks first: "save it first?" when a chat still lists open work
 * (docs/save-before-archive.md), then what the archive would lose. With nothing to warn about,
 * the plain archive confirmation, skipped once you chose "Archive now" in the save box.
 */
async function confirmEveryArchive(
  request: WorkspaceArchiveRequest,
  context: WorkspaceArchiveConfirmContext,
  checkWarnings: CheckArchiveWarnings,
): Promise<{ force: boolean } | null> {
  const client = getHostRuntimeStore().getClient(request.serverId);
  if (!client?.isConnected) {
    request.toast.error(hostAwayText(i18n.t, request.serverId));
    return null;
  }
  const step = await checkSaveBeforeArchive({
    serverId: request.serverId,
    workspaceId: request.workspaceId,
    name: request.name,
    client,
    toast: request.toast,
    onAwaitingConfirmation: context.onAwaitingConfirmation,
  });
  if (step === "stop") return null;
  const checked = await checkWarnings(request, context);
  if (checked !== NOTHING_TO_WARN) return checked;
  if (step === "archive-now") return { force: false };
  context.onAwaitingConfirmation();
  return (await confirmArchive({ subject: "workspace", name: request.name }))
    ? { force: false }
    : null;
}

function startWorkspaceArchive(request: WorkspaceArchiveRequest, confirm: ConfirmArchive): void {
  void runWorkspaceArchiveAttempt({
    workspace: { serverId: request.serverId, workspaceId: request.workspaceId },
    confirm,
    archive: (options) => archiveWorkspaceRecord(request, options),
  });
}

async function archiveWorkspaceRecord(
  request: WorkspaceArchiveRequest,
  options?: { force: boolean },
): Promise<void> {
  const { serverId, workspaceId, toast } = request;
  const client = getHostRuntimeStore().getClient(serverId);
  if (!client?.isConnected) {
    toast.error(hostAwayText(i18n.t, serverId));
    return;
  }
  const workspace = { serverId, workspaceId };
  request.onSetHiding?.(true);
  try {
    request.onArchiveStarted(workspace);
    if (supportsWorkspaceArchiveUndo(serverId)) {
      await archiveWorkspaceWithUndo({
        client,
        workspace,
        force: options?.force,
        toast,
        onArchiveCommitted: () => purgeArchivedWorkspaceState(workspace),
      });
    } else {
      // COMPAT(workspaceArchiveUndo): hosts before v0.15.3 cannot undo; remove after 2027-05-06.
      const outcome = await archiveWorkspaceOptimistically({
        client,
        workspace,
        force: options?.force,
      });
      if (outcome.status === "archived" && outcome.directoryLeftBehind) {
        presentWorkspaceDirectoryLeftBehindNotice(toast, outcome.directoryLeftBehind);
      }
      purgeArchivedWorkspaceState(workspace);
    }
  } catch (error) {
    if (error instanceof WorkspaceArchiveBlockedError) {
      // Something changed on the host after the inspect. The row is back; ask again with the
      // host's new warnings.
      startWorkspaceArchive(request, async (context) => {
        const checked = await confirmHostWarnings(request, error.warnings, context);
        return checked === NOTHING_TO_WARN ? { force: false } : checked;
      });
      return;
    }
    reportArchiveError(request, error);
  } finally {
    request.onSetHiding?.(false);
  }
}

/** Starts an archive workflow for a workspace outside a per-row hook subscription. */
export function launchWorkspaceArchive(input: ArchiveWorkspaceInput & { toast: ToastApi }): void {
  const request: WorkspaceArchiveRequest = {
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    workspaceKind: input.workspaceKind,
    workspaceDirectory: input.workspaceDirectory,
    name: input.name,
    diffStat: input.diffStat,
    warningLabels: input.warningLabels ?? createWorktreeArchiveWarningLabels(i18n.t),
    toast: input.toast,
    onArchiveStarted: input.onArchiveStarted,
    onSetHiding: input.onSetHiding,
  };
  const checkWarnings: CheckArchiveWarnings = supportsWorkspaceArchiveWarnings(input.serverId)
    ? inspectAndConfirm
    : confirmWithClientChecks;
  startWorkspaceArchive(request, (context) => confirmEveryArchive(request, context, checkWarnings));
}

export function useWorkspaceArchive(
  input: ArchiveWorkspaceInput | null,
): WorkspaceArchiveController {
  const targetRef = input ? parseWorkspaceRef(input) : null;
  const target = input && targetRef ? input : null;
  const serverId = target?.serverId ?? null;
  const workspaceId = target?.workspaceId ?? null;
  const workspaceKind = target?.workspaceKind ?? null;
  const workspaceDirectory = target?.workspaceDirectory ?? null;
  const name = target?.name ?? null;
  const diffStat = target?.diffStat;
  const customWarningLabels = target?.warningLabels;
  const onArchiveStarted = target?.onArchiveStarted ?? null;
  const onSetHiding = target?.onSetHiding;
  const { t } = useTranslation();
  const toast = useToast();
  const warningLabels = useMemo(
    () => customWarningLabels ?? createWorktreeArchiveWarningLabels(t),
    [customWarningLabels, t],
  );
  // The archive starts after the host answers and you confirm. By then you may have opened another
  // workspace, so the redirect reads the selection from the latest render.
  const onArchiveStartedRef = useRef(onArchiveStarted);
  onArchiveStartedRef.current = onArchiveStarted;

  const readIsConfirming = useCallback(
    () => (targetRef ? isWorkspaceArchiveAttemptPending(targetRef) : false),
    [targetRef],
  );
  const isConfirming = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsConfirming,
    readIsConfirming,
  );
  const readIsShowingArchiveIndicator = useCallback(
    () => (targetRef ? isWorkspaceArchiveIndicatorVisible(targetRef) : false),
    [targetRef],
  );
  const isShowingArchiveIndicator = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsShowingArchiveIndicator,
    readIsShowingArchiveIndicator,
  );

  const archive = useCallback(() => {
    if (
      serverId === null ||
      workspaceId === null ||
      workspaceKind === null ||
      workspaceDirectory === null ||
      name === null
    ) {
      return;
    }
    launchWorkspaceArchive({
      serverId,
      workspaceId,
      workspaceKind,
      workspaceDirectory,
      name,
      diffStat,
      warningLabels,
      toast,
      onArchiveStarted: (workspace) => onArchiveStartedRef.current?.(workspace),
      onSetHiding,
    });
  }, [
    diffStat,
    name,
    onSetHiding,
    serverId,
    toast,
    warningLabels,
    workspaceDirectory,
    workspaceId,
    workspaceKind,
  ]);

  return {
    archive,
    isConfirming,
    isShowingArchiveIndicator,
  };
}
