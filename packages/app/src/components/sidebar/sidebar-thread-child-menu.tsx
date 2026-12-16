import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useArchivedAgentsMenu } from "@/archived-agents";
import { ChatMenuItems } from "@/chat-menu/chat-menu-items";
import { isWeb } from "@/constants/platform";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  renderTriggerIcon,
  triggerStyle,
  useWorkspaceShowSetup,
  type SidebarWorkspaceMenuActions,
} from "@/components/sidebar/sidebar-workspace-menu";

/**
 * Kebab menu on a Paseo subagent row inside a thread: the same chat menu as the thread row (owner
 * decision Q476), with This chat acting on the subagent. Pin, Labels, Mark as read and Select act
 * on a whole workspace, so they stay on the thread row; the Workspace rows are the thread's.
 * Archive archives the subagent and confirms before it runs.
 */
export function SidebarThreadChildMenu({
  serverId,
  workspaceId,
  agentId,
  workspaceActions,
  openInFileManagerPath,
  onRenameChat,
  onArchive,
  open,
  onOpenChange,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  /** The thread row's menu actions; only its Workspace rows are used here. */
  workspaceActions: SidebarWorkspaceMenuActions;
  openInFileManagerPath: string | null | undefined;
  onRenameChat: () => void;
  onArchive: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const archivedAgents = useArchivedAgentsMenu(
    useMemo(() => ({ serverId, workspaceId }), [serverId, workspaceId]),
    `sidebar-thread-child-menu-archived-agents-${agentId}`,
  );
  const onShowSetup = useWorkspaceShowSetup(serverId, workspaceId);
  const chat = useMemo(() => ({ serverId, agentId }), [agentId, serverId]);
  const testID = useCallback(
    (slug: string) => `sidebar-thread-child-menu-${slug}-${agentId}`,
    [agentId],
  );
  const archiveLabel = t("sidebar.workspace.actions.archive");
  const archive = useMemo(
    () => ({ label: archiveLabel, onSelect: onArchive }),
    [archiveLabel, onArchive],
  );
  const { onCopyPath, onImportSession } = workspaceActions;
  const copyPath = useMemo(() => (onCopyPath ? { onSelect: onCopyPath } : null), [onCopyPath]);
  const importSession = useMemo(
    () => (onImportSession ? { onSelect: onImportSession } : null),
    [onImportSession],
  );
  const openInFileManager = useMemo(
    () => ({ serverId, path: openInFileManagerPath }),
    [openInFileManagerPath, serverId],
  );
  return (
    <DropdownMenu compactMode="sheet" open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        hitSlop={8}
        style={triggerStyle}
        accessibilityRole={isWeb ? undefined : "button"}
        accessibilityLabel={t("sidebar.workspace.actions.menu")}
        testID={`sidebar-thread-child-kebab-${agentId}`}
      >
        {renderTriggerIcon}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        width={260}
        pages={archivedAgents.pages}
        sheetTitle={t("sidebar.workspace.actions.menu")}
      >
        <ChatMenuItems
          chat={chat}
          testID={testID}
          onRenameChat={onRenameChat}
          archive={archive}
          copyPath={copyPath}
          openInFileManager={openInFileManager}
          onCopyBranchName={workspaceActions.onCopyBranchName}
          onRenameWorkspace={workspaceActions.onRename}
          importSession={importSession}
          archivedAgentsTrigger={archivedAgents.trigger}
          onShowSetup={onShowSetup}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
