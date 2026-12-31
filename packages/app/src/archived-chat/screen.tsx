import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useChatFindTitleAction } from "@/agent-stream/chat-find/reach";
import { supportsStreamTopOverlay } from "@/agent-stream/top-overlay";
import { ArchivedCallout } from "@/components/archived-agent-callout";
import { BackHeader } from "@/components/headers/back-header";
import { CompactHeader } from "@/components/headers/compact-header";
import { SidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import { LoadingState } from "@/components/ui/loading-state";
import { useIsCompactFormFactor } from "@/constants/layout";
import { VisitHistoryButtons } from "@/navigation/visit-history/buttons";
import { useSettingsCoversWorkspace } from "@/navigation/settings-presentation/covers-workspace";
import { createLazyPanel } from "@/panels/lazy-panel";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { WorkspaceHeaderBar } from "@/screens/workspace/header/workspace-header-bar";
import { WorkspaceCenterColumn } from "@/screens/workspace/workspace-center-column";
import { WorkspaceHeaderProjectRow } from "@/screens/workspace/workspace-header-project-row";
import { useCenterChromeLayout } from "@/shell-layout/provider";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { withoutRequestDetails } from "@/utils/error-messages";
import { prepareWorkspaceTab } from "@/utils/prepare-workspace-tab";
import { useWorkspaceRef } from "@/workspace/context";
import { FileOverChat, useFilesOverChat } from "./file-over-chat";
import { useBackToList } from "./list-behind";
import { ArchivedChatMenu } from "./menu";
import type { ArchivedChat, ArchivedCoverState } from "./which-chat";

// The conversation imports the panels, whose modules read the workspace screen.
const AgentEmbed = createLazyPanel(
  async () => (await import("@/agent-embed")).AgentEmbed,
  <LoadingState />,
);

const FOLDER_GONE_REASONS = new Set(["workspace_directory_missing", "project_directory_missing"]);

/**
 * An archived chat, read where its workspace would be: the chat's own title, messages and find, and
 * the archived line where the message box was. Looking changes nothing on the host; only Unarchive
 * does, and the live chat then takes this one's place.
 */
export function ArchivedChatScreen({
  chat,
  state,
  isFocused,
  onUnarchive,
}: {
  chat: ArchivedChat;
  state: ArchivedCoverState;
  isFocused: boolean;
  onUnarchive: () => void;
}) {
  const workspace = useWorkspaceRef();
  const { serverId, workspaceId } = workspace;
  const { agentId } = chat;
  const active = useSettingsCoversWorkspace() ? false : isFocused;
  const files = useFilesOverChat(agentId, active);
  const cwd = useSessionStore((store) => {
    const session = store.sessions[serverId];
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.cwd ?? "";
  });
  const handleUnarchive = useCallback(() => {
    // The live workspace opens on the chat that was being read, however it was reached.
    prepareWorkspaceTab(
      { serverId, workspaceId, target: { kind: "agent", agentId }, pin: true },
      { openTab: useWorkspaceLayoutStore.getState().deferOpenTab },
    );
    onUnarchive();
  }, [agentId, onUnarchive, serverId, workspaceId]);
  const archivedNotice = useMemo(
    () => <ArchivedNotice state={state} onUnarchive={handleUnarchive} />,
    [handleUnarchive, state],
  );
  const chatFocus = useMemo(() => {
    const isChatActive = active && files.file === null;
    return createPaneFocusContextValue({
      isWorkspaceFocused: isChatActive,
      isPaneFocused: isChatActive,
    });
  }, [active, files.file]);
  const { file, title: fileTitle, close: closeFile } = files;
  const backToList = useBackToList(workspace, {
    isFocused,
    handlesAndroidBack: active && file === null,
  });
  const header = useMemo(
    () =>
      file ? (
        <BackHeader title={fileTitle ?? undefined} onBack={closeFile} />
      ) : (
        <ArchivedChatHeader chat={chat} state={state} onBack={backToList} />
      ),
    [backToList, chat, closeFile, file, fileTitle, state],
  );
  const isCompact = useIsCompactFormFactor();
  const centerChrome = useCenterChromeLayout();

  return (
    <WorkspaceCenterColumn
      corners="both"
      header={header}
      floating={isCompact && supportsStreamTopOverlay && file === null}
      headerHeight={centerChrome.headerHeight}
      shouldPaintPaneSurface
    >
      <View style={styles.body} testID="archived-chat">
        <PaneFocusProvider value={chatFocus}>
          <AgentEmbed
            serverId={serverId}
            agentId={agentId}
            composer={null}
            archivedNotice={archivedNotice}
            onOpenFile={files.openFile}
          />
        </PaneFocusProvider>
        {file ? (
          <FileOverChat
            key={`${file.serverId ?? ""}:${file.path}`}
            workspace={workspace}
            agentId={agentId}
            root={cwd}
            files={files}
            file={file}
            active={active}
          />
        ) : null}
      </View>
    </WorkspaceCenterColumn>
  );
}

function ArchivedNotice({
  state,
  onUnarchive,
}: {
  state: ArchivedCoverState;
  onUnarchive: () => void;
}) {
  const { t } = useTranslation();
  if (state.kind === "recoveryUnavailable") {
    return (
      <ArchivedCallout
        isUnarchiving={false}
        onUnarchive={null}
        note={
          FOLDER_GONE_REASONS.has(state.reason)
            ? t("agentPanel.archived.folderGone")
            : state.message
        }
        noteTestID="workspace-archived-reason"
        error={null}
        errorTestID="workspace-recovery-error"
      />
    );
  }
  const { phase, error, recovery } = state.recovery;
  // The host makes the worktree again, which is the one case where the branch is news.
  const branch = recovery.action === "restore" ? recovery.branch : null;
  return (
    <ArchivedCallout
      isUnarchiving={phase === "unarchiving"}
      onUnarchive={onUnarchive}
      actionLabel={phase === "failed" ? t("common.actions.retry") : undefined}
      note={branch ? `${t("workspace.route.recovery.branch")} ${branch}` : null}
      noteTestID="workspace-archived-branch"
      error={error && withoutRequestDetails(error)}
      actionTestID="workspace-recovery-action"
      errorTestID="workspace-recovery-error"
    />
  );
}

function ArchivedChatHeader({
  chat,
  state,
  onBack,
}: {
  chat: ArchivedChat;
  state: ArchivedCoverState;
  /** Back to the list he picked the chat from, while there is one. */
  onBack: (() => void) | null;
}) {
  const { serverId } = useWorkspaceRef();
  const { agentId, workspace } = chat;
  const isCompact = useIsCompactFormFactor();
  const ref = useMemo(() => ({ serverId, agentId }), [agentId, serverId]);
  const titleAction = useChatFindTitleAction(ref);
  const title =
    state.kind === "archived" ? state.recovery.recovery.workspaceName : (workspace?.name ?? "");
  const projectName = workspace?.projectName ?? null;
  const subtitle = useMemo(
    () => (
      <WorkspaceHeaderProjectRow
        subtitle={projectName}
        isSubtitleDistinct={projectName !== null && projectName !== title}
        serverId={serverId}
        activeAgentId={agentId}
      />
    ),
    [agentId, projectName, serverId, title],
  );
  const menu = useMemo(
    () => <ArchivedChatMenu chat={ref} workspace={workspace} />,
    [ref, workspace],
  );
  const wideLeading = useMemo(
    () => (
      <>
        <SidebarMenuToggle pill />
        <VisitHistoryButtons onBack={onBack} />
      </>
    ),
    [onBack],
  );
  if (isCompact) {
    return (
      <CompactHeader
        navigation={onBack ? "back" : "menu"}
        onBack={onBack ?? undefined}
        title={title}
        titleTestID="workspace-archived-name"
        subtitle={subtitle}
        titleAction={titleAction}
        actions={menu}
      />
    );
  }
  return (
    <WorkspaceHeaderBar
      isLoading={false}
      title={title}
      titleTestID="workspace-archived-name"
      subtitle={subtitle}
      titleAction={titleAction}
      leading={wideLeading}
      menu={menu}
      trailing={null}
    />
  );
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
    minHeight: 0,
  },
});
