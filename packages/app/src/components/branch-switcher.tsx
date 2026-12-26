import { useCallback, useMemo, useRef } from "react";
import { Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import GitBranch from "lucide-react-native/icons/git-branch";
import ArchiveRestore from "lucide-react-native/icons/archive-restore";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { Theme } from "@/styles/theme";
import { Combobox, ComboboxItem, type ComboboxProps } from "@/components/ui/combobox";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import { useBranchSwitcher } from "@/hooks/use-branch-switcher";
import { ToolbarLabelSelectTrigger } from "@/components/ui/toolbar-label-trigger";

interface BranchSwitcherProps {
  currentBranchName: string | null;
  serverId: string;
  workspaceId: string;
  workspaceDirectory: string | null;
  isGitCheckout: boolean;
  testID?: string;
}

const foregroundMutedIconColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedArchiveRestore = withUnistyles(ArchiveRestore);
const RESTORE_ICON = <ThemedArchiveRestore size={14} uniProps={foregroundMutedIconColorMapping} />;

export function BranchSwitcher({
  currentBranchName,
  serverId,
  workspaceId,
  workspaceDirectory,
  isGitCheckout,
  testID = "workspace-header-branch-switcher",
}: BranchSwitcherProps) {
  const { t } = useTranslation();
  const anchorRef = useRef<View>(null);
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const toast = useToast();
  const queryClient = useQueryClient();

  const {
    branchOptions,
    isLoadingBranches,
    isFetchingBranches,
    branchError,
    isOpen,
    setIsOpen,
    handleBranchSelect,
    hasSavedWork,
    handleRestoreSavedWork,
  } = useBranchSwitcher({
    client,
    normalizedServerId: serverId,
    normalizedWorkspaceId: workspaceId,
    workspaceDirectory,
    currentBranchName,
    isGitCheckout,
    isConnected,
    toast,
    queryClient,
  });

  const handleOpen = useCallback(() => setIsOpen(true), [setIsOpen]);

  const branchLeadingSlot = useMemo(
    () => <ThemedGitBranch size={14} uniProps={foregroundMutedIconColorMapping} />,
    [],
  );

  const renderBranchOption = useCallback<NonNullable<ComboboxProps["renderOption"]>>(
    ({ option, selected, active, onPress }) => (
      <ComboboxItem
        label={option.label}
        selected={selected}
        active={active}
        onPress={onPress}
        leadingSlot={branchLeadingSlot}
      />
    ),
    [branchLeadingSlot],
  );

  let emptyText = t("branchSwitcher.empty");
  if (isLoadingBranches) emptyText = t("common.states.loading");
  else if (branchError) emptyText = "";

  const footer = useMemo(() => {
    if (branchError) {
      return (
        <View style={styles.footer}>
          <Text accessibilityRole="alert" style={styles.error}>
            {isFetchingBranches ? t("common.states.loading") : t("branchSwitcher.failedToLoad")}
          </Text>
        </View>
      );
    }
    if (!hasSavedWork) return undefined;
    return (
      <View style={styles.restore}>
        <ComboboxItem
          testID="branch-switcher-restore-saved"
          label={t("branchSwitcher.restoreSaved")}
          leadingSlot={RESTORE_ICON}
          onPress={handleRestoreSavedWork}
        />
      </View>
    );
  }, [branchError, handleRestoreSavedWork, hasSavedWork, isFetchingBranches, t]);

  if (!currentBranchName) {
    // A commit is checked out, or the repository has no commits yet. Work stashed from here has no
    // branch to be offered back on, so there is nothing to switch from.
    return (
      <Text style={styles.noBranch} numberOfLines={1} testID={testID}>
        {t("branchSwitcher.noBranch")}
      </Text>
    );
  }

  return (
    <View ref={anchorRef} collapsable={false} style={styles.anchor}>
      <Tooltip delayDuration={300} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild>
          <ToolbarLabelSelectTrigger
            testID={testID}
            label={currentBranchName}
            open={isOpen}
            disabled={!isConnected}
            onPress={handleOpen}
            accessibilityRole="button"
            accessibilityLabel={t("branchSwitcher.currentBranch", {
              branchName: currentBranchName,
            })}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <Text style={styles.tooltipText}>{t("branchSwitcher.triggerTooltip")}</Text>
        </TooltipContent>
      </Tooltip>
      <Combobox
        options={branchOptions}
        value={currentBranchName}
        onSelect={handleBranchSelect}
        searchable
        placeholder={t("branchSwitcher.placeholder")}
        searchPlaceholder={t("branchSwitcher.searchPlaceholder")}
        emptyText={emptyText}
        footer={footer}
        title={t("branchSwitcher.title")}
        open={isOpen}
        onOpenChange={setIsOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
        desktopPreventInitialFlash
        desktopMinWidth={280}
        renderOption={renderBranchOption}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  anchor: {
    flexShrink: 1,
    minWidth: 0,
  },
  footer: { padding: theme.spacing[3], gap: theme.spacing[2] },
  restore: { paddingVertical: theme.spacing[1] },
  noBranch: {
    flexShrink: 1,
    paddingHorizontal: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  error: { color: theme.colors.statusDanger, fontSize: theme.fontSize.sm },
  tooltipText: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.sm,
  },
}));
