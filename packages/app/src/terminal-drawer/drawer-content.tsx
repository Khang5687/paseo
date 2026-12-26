import { useCallback } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TerminalLocalFileLinkTarget } from "@/components/terminal-emulator-contract";
import { TerminalPane } from "@/components/terminal-pane";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePaneContext, usePaneFocus } from "@/panels/pane-context";
import { normalizeWorkspaceFileLocation, type OpenFileDisposition } from "@/workspace/file-open";
import { showExplorerSidebar } from "@/workspace-tabs/explorer-sidebar";
import { DrawerHeader } from "./drawer-header";
import type { ChatTerminalDrawer } from "./use-chat-terminal-drawer";

/** The header and the active terminal; shared by the desktop dock and the phone sheet. */
export function DrawerContent({
  drawer,
  focused,
  onShowChat,
}: {
  drawer: ChatTerminalDrawer;
  focused: boolean;
  onShowChat?: () => void;
}) {
  const compact = useIsCompactFormFactor();
  const { workspace, commands } = usePaneContext();
  const { openTab, openFileInWorkspace } = commands;
  const { isWorkspaceFocused, isInteractive } = usePaneFocus();
  const { activeTerminalId, chat, view, closeTerminal, popOut, setMaximized } = drawer;

  const handleCloseActive = useCallback(() => {
    if (activeTerminalId) closeTerminal(activeTerminalId);
  }, [activeTerminalId, closeTerminal]);
  const openTerminalTab = useCallback(
    (terminalId: string) => openTab({ kind: "terminal", terminalId }),
    [openTab],
  );
  const handlePopOutActive = useCallback(() => {
    if (activeTerminalId) void popOut(activeTerminalId, openTerminalTab);
  }, [activeTerminalId, openTerminalTab, popOut]);
  const handleOpenPath = useCallback(
    (target: TerminalLocalFileLinkTarget, disposition: OpenFileDisposition) => {
      const location = normalizeWorkspaceFileLocation(target);
      if (location) openFileInWorkspace({ location, disposition });
    },
    [openFileInWorkspace],
  );
  const handleToggleMaximized = useCallback(
    () => setMaximized(!view.maximized),
    [setMaximized, view.maximized],
  );
  const handleOpenFileExplorer = useCallback(() => {
    showExplorerSidebar({
      isCompact: compact,
      workspaceKey: workspace.key,
    });
  }, [compact, workspace.key]);

  return (
    <View style={styles.content}>
      <DrawerHeader
        terminals={chat.terminals}
        activeTerminalId={activeTerminalId}
        compact={compact}
        isCreating={chat.isCreating}
        maximized={view.maximized}
        onSelect={drawer.select}
        onAdd={drawer.addTerminal}
        onCloseActive={handleCloseActive}
        onPopOutActive={handlePopOutActive}
        onToggleMaximized={handleToggleMaximized}
        onHide={drawer.hide}
        onShowChat={onShowChat}
      />
      <View style={styles.body}>
        {activeTerminalId && chat.workspaceDirectory ? (
          <TerminalPane
            key={activeTerminalId}
            serverId={workspace.serverId}
            workspaceId={workspace.workspaceId}
            cwd={chat.workspaceDirectory}
            terminalId={activeTerminalId}
            isWorkspaceFocused={isWorkspaceFocused}
            isPaneFocused={isInteractive && focused}
            onOpenFileExplorer={handleOpenFileExplorer}
            onOpenPath={handleOpenPath}
            onSwipe={drawer.selectNeighbor}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create(() => ({
  content: {
    flex: 1,
    minHeight: 0,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
}));
