import type { ToastApi } from "@/components/toast-host";
import type { CheckoutStatusClient } from "@/git/checkout-status-cache";
import {
  confirmRiskyBulkWorktreeArchive,
  readWorktreeArchiveRisk,
  type WorktreeArchiveConfirmationInput,
} from "@/git/worktree-archive-warning";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { ActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { redirectIfArchivingActiveWorkspace } from "@/utils/sidebar-workspace-archive-redirect";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import {
  archiveWorkspacesWithUndo,
  hasUndoableWorkspaceArchive,
  supportsWorkspaceArchiveUndo,
  type UndoableWorkspaceArchiveClient,
} from "@/workspace/archive-undo";
import {
  archiveWorkspaceOptimistically,
  type WorkspaceArchiveTarget,
} from "@/workspace/workspace-archive";
import type { WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import {
  askSaveBeforeArchive,
  supportsSaveBeforeArchive,
  type SaveBeforeArchiveClient,
} from "@/workspace/save-before-archive";
import { getCurrentWorkspaceArchiveImpact } from "@/workspace/archive-impact";

export interface BulkArchiveClient
  extends UndoableWorkspaceArchiveClient, CheckoutStatusClient, SaveBeforeArchiveClient {}

export interface BulkArchiveWorkspacesDeps {
  getClient: (serverId: string) => BulkArchiveClient | null;
  supportsUndo: (serverId: string) => boolean;
  readWorktreeRisk: typeof readWorktreeArchiveRisk;
  confirmRiskyBulkArchive: typeof confirmRiskyBulkWorktreeArchive;
  archiveWithUndo: typeof archiveWorkspacesWithUndo;
  archiveWithoutUndo: typeof archiveWorkspaceOptimistically;
  hasActiveUndo: () => boolean;
  purgeWorkspaceState: (workspace: WorkspaceArchiveTarget) => void;
  redirectActiveWorkspace: (workspace: WorkspaceArchiveTarget) => void;
  supportsSaveBeforeArchive: (serverId: string) => boolean;
  askSaveBeforeArchive: typeof askSaveBeforeArchive;
}

function defaultPurgeWorkspaceState(workspace: WorkspaceArchiveTarget): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey(workspace);
  if (workspaceKey) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
}

export function createDefaultBulkArchiveDeps(
  getActiveWorkspaceSelection: () => ActiveWorkspaceSelection | null,
): BulkArchiveWorkspacesDeps {
  return {
    getClient: (serverId) => getHostRuntimeStore().getClient(serverId),
    supportsUndo: supportsWorkspaceArchiveUndo,
    readWorktreeRisk: readWorktreeArchiveRisk,
    confirmRiskyBulkArchive: confirmRiskyBulkWorktreeArchive,
    archiveWithUndo: archiveWorkspacesWithUndo,
    archiveWithoutUndo: archiveWorkspaceOptimistically,
    hasActiveUndo: hasUndoableWorkspaceArchive,
    purgeWorkspaceState: defaultPurgeWorkspaceState,
    redirectActiveWorkspace: (workspace) => {
      redirectIfArchivingActiveWorkspace({
        serverId: workspace.serverId,
        workspaceId: workspace.workspaceId,
        activeWorkspaceSelection: getActiveWorkspaceSelection(),
      });
    },
    supportsSaveBeforeArchive,
    askSaveBeforeArchive,
  };
}

function formatArchiveFailureMessage(failures: ReadonlyArray<{ error: unknown }>): string {
  if (failures.length > 1) {
    return i18n.t("sidebar.workspace.toasts.archiveMultipleFailed", { count: failures.length });
  }
  const error = failures[0]?.error;
  return error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed");
}

interface ResolvedWorkspaceTarget {
  entry: SidebarWorkspaceEntry;
  client: BulkArchiveClient;
}

// One request per host: a selection can span several.
function groupByServer(
  items: readonly ResolvedWorkspaceTarget[],
): Array<{ client: BulkArchiveClient; items: ResolvedWorkspaceTarget[] }> {
  const groups = new Map<string, { client: BulkArchiveClient; items: ResolvedWorkspaceTarget[] }>();
  for (const item of items) {
    const group = groups.get(item.entry.serverId);
    if (group) group.items.push(item);
    else groups.set(item.entry.serverId, { client: item.client, items: [item] });
  }
  return [...groups.values()];
}

/**
 * The workspaces the bulk archive goes on with, or null to stop. A failed save is archived without
 * asking again; a workspace you chose to save is its host's to archive from here on.
 */
async function askSaveBeforeArchiveForSelection(input: {
  resolved: readonly ResolvedWorkspaceTarget[];
  toast: ToastApi;
  deps: BulkArchiveWorkspacesDeps;
}): Promise<ResolvedWorkspaceTarget[] | null> {
  const { resolved, toast, deps } = input;
  const askable = resolved.filter(
    ({ entry }) => !entry.archiveSaveStatus && deps.supportsSaveBeforeArchive(entry.serverId),
  );
  const open = new Map<ResolvedWorkspaceTarget, WorkspaceOpenWorkChat[]>();
  try {
    await Promise.all(
      groupByServer(askable).map(async ({ client, items }) => {
        const result = await client.getWorkspaceOpenWork(
          items.map(({ entry }) => entry.workspaceId),
        );
        for (const item of items) {
          const chats = result.find((w) => w.workspaceId === item.entry.workspaceId)?.chats ?? [];
          if (chats.length > 0) open.set(item, chats);
        }
      }),
    );
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
    );
    return null;
  }
  if (open.size === 0) return [...resolved];

  const choice = await deps.askSaveBeforeArchive({
    workspaces: [...open].map(([item, chats]) => ({ name: item.entry.name, chats })),
    totalCount: resolved.length,
  });
  if (choice === null) return null;
  if (choice === "now") return [...resolved];

  try {
    await Promise.all(
      groupByServer([...open.keys()]).map(({ client, items }) =>
        client.saveAndArchiveWorkspaces(items.map(({ entry }) => entry.workspaceId)),
      ),
    );
  } catch (error) {
    toast.error(
      error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
    );
    return null;
  }
  return resolved.filter((item) => !open.has(item));
}

async function collectBulkArchiveRisks(input: {
  resolved: readonly ResolvedWorkspaceTarget[];
  toast: ToastApi;
  readWorktreeRisk: BulkArchiveWorkspacesDeps["readWorktreeRisk"];
}): Promise<{
  riskyWorkspaces: WorktreeArchiveConfirmationInput[];
  dirtyWorktrees: Set<SidebarWorkspaceEntry>;
} | null> {
  const dirtyWorktrees = new Set<SidebarWorkspaceEntry>();
  const worktreeRiskByEntry = new Map<
    SidebarWorkspaceEntry,
    Pick<WorktreeArchiveConfirmationInput, "isDirty" | "aheadOfOrigin">
  >();
  const worktrees = input.resolved.filter((item) => item.entry.workspaceKind === "worktree");
  if (worktrees.length > 0) {
    try {
      await Promise.all(
        worktrees.map(async ({ entry, client }) => {
          const risk = await input.readWorktreeRisk(client, entry.workspaceDirectory);
          if (risk.isDirty) dirtyWorktrees.add(entry);
          worktreeRiskByEntry.set(entry, risk);
        }),
      );
    } catch (error) {
      input.toast.error(
        error instanceof Error ? error.message : i18n.t("sidebar.workspace.toasts.archiveFailed"),
      );
      return null;
    }
  }

  const riskyWorkspaces: WorktreeArchiveConfirmationInput[] = [];
  for (const { entry } of input.resolved) {
    const worktreeRisk = worktreeRiskByEntry.get(entry);
    const { runningAgentCount } = getCurrentWorkspaceArchiveImpact({
      serverId: entry.serverId,
      workspaceId: entry.workspaceId,
    });
    if (!worktreeRisk && runningAgentCount === 0) continue;
    riskyWorkspaces.push({
      workspaceName: entry.name,
      ...(worktreeRisk
        ? {
            diffStat: entry.diffStat,
            isDirty: worktreeRisk.isDirty,
            aheadOfOrigin: worktreeRisk.aheadOfOrigin,
          }
        : {}),
      ...(runningAgentCount > 0 ? { runningAgentCount } : {}),
    });
  }

  return { riskyWorkspaces, dirtyWorktrees };
}

export async function archiveSelectedWorkspaces(input: {
  workspaces: readonly SidebarWorkspaceEntry[];
  toast: ToastApi;
  fallbackErrorToast?: ToastApi;
  onArchiveStarted: () => void;
  deps: BulkArchiveWorkspacesDeps;
}): Promise<boolean> {
  const { workspaces, toast, fallbackErrorToast, onArchiveStarted, deps } = input;
  if (workspaces.length === 0) return false;

  const selected: ResolvedWorkspaceTarget[] = [];
  for (const entry of workspaces) {
    const client = deps.getClient(entry.serverId);
    if (!client) {
      toast.error(i18n.t("sidebar.workspace.toasts.hostDisconnected"));
      return false;
    }
    selected.push({ entry, client });
  }

  // Save before archive (docs/save-before-archive.md): one box lists the open work of every
  // selected chat. "Save, then archive" hands those to their hosts and archives the clean ones now.
  const resolved = await askSaveBeforeArchiveForSelection({ resolved: selected, toast, deps });
  if (resolved === null) return false;
  if (resolved.length === 0) {
    onArchiveStarted();
    return true;
  }

  const riskSummary = await collectBulkArchiveRisks({
    resolved,
    toast,
    readWorktreeRisk: deps.readWorktreeRisk,
  });
  if (!riskSummary) {
    return false;
  }
  const { riskyWorkspaces, dirtyWorktrees } = riskSummary;

  if (riskyWorkspaces.length > 0) {
    const confirmed = await deps.confirmRiskyBulkArchive({
      totalCount: resolved.length,
      riskyWorkspaces,
    });
    if (!confirmed) {
      return false;
    }
  }

  // Redirect before optimistic removal hides the active workspace from the session store.
  for (const { entry } of resolved) {
    deps.redirectActiveWorkspace({ serverId: entry.serverId, workspaceId: entry.workspaceId });
  }

  onArchiveStarted();

  const undoable: ResolvedWorkspaceTarget[] = [];
  const legacy: ResolvedWorkspaceTarget[] = [];
  for (const item of resolved) {
    if (deps.supportsUndo(item.entry.serverId)) {
      undoable.push(item);
    } else {
      legacy.push(item);
    }
  }

  const failures: Array<{ error: unknown }> = [];
  let showPartialFailure: (message: string) => boolean = () => false;

  await Promise.all([
    undoable.length > 0
      ? (async () => {
          const result = await deps.archiveWithUndo({
            entries: undoable.map(({ entry, client }) => {
              const workspace = { serverId: entry.serverId, workspaceId: entry.workspaceId };
              return {
                client,
                workspace,
                force: dirtyWorktrees.has(entry) || undefined,
                onArchiveCommitted: () => deps.purgeWorkspaceState(workspace),
              };
            }),
            toast,
          });
          failures.push(...result.failures);
          showPartialFailure = result.showPartialFailure;
        })()
      : Promise.resolve(),
    // COMPAT(workspaceArchiveUndo): hosts before v0.15.3 cannot undo; remove after 2027-05-06.
    ...legacy.map(async ({ entry, client }) => {
      const workspace = { serverId: entry.serverId, workspaceId: entry.workspaceId };
      try {
        await deps.archiveWithoutUndo({
          client,
          workspace,
          force: dirtyWorktrees.has(entry) || undefined,
        });
        deps.purgeWorkspaceState(workspace);
      } catch (error) {
        failures.push({ error });
      }
    }),
  ]);

  if (failures.length > 0) {
    const errorMessage = formatArchiveFailureMessage(failures);
    if (!showPartialFailure(errorMessage)) {
      // If a newer batch now owns the sidebar Undo toast, surface this older failure on the
      // app-level toast instead of displacing the active Undo window and purging its layouts.
      const errorToast = deps.hasActiveUndo() ? (fallbackErrorToast ?? toast) : toast;
      errorToast.error(errorMessage);
    }
  }

  return failures.length === 0;
}
