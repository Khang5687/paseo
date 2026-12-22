import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ChangesSurface } from "@/git/diff-pane";
import { useAddFileToChat } from "@/panels/use-add-file-to-chat";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { WindowChromeRegion } from "@/utils/desktop-window";
import { useWorkspaceScreenModel } from "@/workspace/context";
import type { WorkspaceRef } from "@/workspace/ref";
import { useChangedFileReaderStore } from "./store";

/** One changed file beside the chat. The Explorer's frame hosts it in the Explorer's place. */
export function ChangedFileReader({ workspace, path }: { workspace: WorkspaceRef; path: string }) {
  const { serverId, workspaceId, key: workspaceKey } = workspace;
  const cwd = useWorkspaceDirectory(serverId, workspaceId);
  const { commands } = useWorkspaceScreenModel();
  const { addFile, canAddToChat } = useAddFileToChat(workspace);
  const fileReader = useMemo(() => {
    const { open, close } = useChangedFileReaderStore.getState();
    return {
      onSelectPath: (nextPath: string) => open(workspaceKey, nextPath),
      onClose: () => close(workspaceKey),
    };
  }, [workspaceKey]);
  const handleOpenFile = useCallback(
    (filePath: string) => commands.files.openPreferred({ location: { path: filePath } }),
    [commands],
  );
  if (!cwd) return null;
  return (
    <WindowChromeRegion corners="top-right">
      <View style={styles.container} testID="changed-file-reader">
        <ChangesSurface
          workspace={workspace}
          cwd={cwd}
          presentation="file"
          focusPath={path}
          fileReader={fileReader}
          onOpenFile={handleOpenFile}
          onAddToChat={canAddToChat ? addFile : undefined}
        />
      </View>
    </WindowChromeRegion>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    borderLeftWidth: theme.borderWidth[1],
    borderLeftColor: theme.colors.border,
  },
}));
