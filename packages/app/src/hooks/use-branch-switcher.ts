import { useState, useCallback, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { useHostQuery } from "@/data/host-query";
import { useTranslation } from "react-i18next";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ComboboxOption } from "@/components/ui/combobox";
import type { ToastApi } from "@/components/toast-host";
import { invalidateCheckoutGitQueriesForClient } from "@/git/query-keys";
import {
  createBranchSwitcherOperations,
  findSavedWork,
  restoreSavedWork,
  switchBranchKeepingWork,
  type BranchSwitchPrompts,
} from "@/git/branch-switcher-operations";
import { confirmDialog } from "@/utils/confirm-dialog";

interface UseBranchSwitcherInput {
  client: DaemonClient | null;
  normalizedServerId: string;
  normalizedWorkspaceId: string;
  workspaceDirectory: string | null;
  currentBranchName: string | null;
  isGitCheckout: boolean;
  isConnected: boolean;
  toast: ToastApi;
  queryClient: QueryClient;
}

interface UseBranchSwitcherResult {
  branchOptions: ComboboxOption[];
  isLoadingBranches: boolean;
  isFetchingBranches: boolean;
  branchError: Error | null;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  handleBranchSelect: (branchId: string) => void;
  hasSavedWork: boolean;
  handleRestoreSavedWork: () => void;
}

export function useBranchSwitcher({
  client,
  normalizedServerId,
  normalizedWorkspaceId,
  workspaceDirectory,
  currentBranchName,
  isGitCheckout,
  isConnected,
  toast,
  queryClient,
}: UseBranchSwitcherInput): UseBranchSwitcherResult {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  // Git operations are bound to the workspace directory; the opaque workspace id is
  // used only for query cache identity below, never as a cwd.
  const operations = useMemo(
    () =>
      client && workspaceDirectory
        ? createBranchSwitcherOperations(client, workspaceDirectory)
        : null,
    [client, workspaceDirectory],
  );

  const branchSuggestionsQuery = useHostQuery({
    serverId: normalizedServerId,
    queryKey: ["branchSuggestions", normalizedServerId, normalizedWorkspaceId],
    read: async (hostClient) => {
      if (!workspaceDirectory) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const payload = await createBranchSwitcherOperations(
        hostClient,
        workspaceDirectory,
      ).getBranchSuggestions(200);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.branches ?? [];
    },
    enabled: isOpen && isGitCheckout && Boolean(operations) && isConnected,
    dataShape: "value",
    staleTimeMs: 15_000,
    refetchOnMount: false,
    retry: false,
  });

  const branchOptions = useMemo<ComboboxOption[]>(() => {
    const branches = branchSuggestionsQuery.data ?? [];
    return branches.map((name) => ({ id: name, label: name }));
  }, [branchSuggestionsQuery.data]);

  const stashListQueryKey = useMemo(
    () => ["stashList", normalizedServerId, normalizedWorkspaceId] as const,
    [normalizedServerId, normalizedWorkspaceId],
  );

  const invalidateStashAndCheckout = useCallback(async () => {
    if (!workspaceDirectory) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: stashListQueryKey }),
      invalidateCheckoutGitQueriesForClient(queryClient, {
        serverId: normalizedServerId,
        cwd: workspaceDirectory,
      }),
    ]);
  }, [queryClient, stashListQueryKey, normalizedServerId, workspaceDirectory]);

  const savedWorkQuery = useHostQuery({
    serverId: normalizedServerId,
    queryKey: stashListQueryKey,
    read: async () =>
      operations && currentBranchName
        ? (await findSavedWork(operations, currentBranchName)) !== null
        : false,
    enabled: isOpen && isGitCheckout && Boolean(operations) && isConnected,
    dataShape: "value",
    staleTimeMs: 0,
    retry: false,
  });

  const prompts = useMemo<BranchSwitchPrompts>(
    () => ({
      confirmStash: () =>
        confirmDialog({
          title: t("branchSwitcher.uncommittedTitle"),
          message: t("branchSwitcher.uncommittedMessage"),
          confirmLabel: t("branchSwitcher.stashAndSwitch"),
          cancelLabel: t("common.actions.cancel"),
        }),
      confirmRestore: () =>
        confirmDialog({
          title: t("branchSwitcher.restoreStashTitle"),
          message: t("branchSwitcher.restoreStashMessage"),
          confirmLabel: t("branchSwitcher.restore"),
          cancelLabel: t("branchSwitcher.later"),
        }),
      showRestored: () => void toast.show(t("branchSwitcher.stashRestored")),
      showError: (message) => toast.error(message),
      refresh: invalidateStashAndCheckout,
    }),
    [invalidateStashAndCheckout, t, toast],
  );

  const handleBranchSelect = useCallback(
    (branchId: string) => {
      if (branchId === currentBranchName || !operations) return;
      switchBranchKeepingWork(operations, { from: currentBranchName, to: branchId }, prompts).catch(
        (error: unknown) => {
          toast.error(error instanceof Error ? error.message : t("branchSwitcher.failedToSwitch"));
        },
      );
    },
    [currentBranchName, operations, prompts, t, toast],
  );

  const handleRestoreSavedWork = useCallback(() => {
    if (!currentBranchName || !operations) return;
    setIsOpen(false);
    restoreSavedWork(operations, currentBranchName, prompts).catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : t("branchSwitcher.failedToRestore"));
    });
  }, [currentBranchName, operations, prompts, t, toast]);

  return {
    branchOptions,
    isLoadingBranches: branchSuggestionsQuery.isPending,
    isFetchingBranches: branchSuggestionsQuery.isFetching,
    branchError: branchSuggestionsQuery.error,
    isOpen,
    setIsOpen,
    handleBranchSelect,
    hasSavedWork: savedWorkQuery.data === true,
    handleRestoreSavedWork,
  };
}
