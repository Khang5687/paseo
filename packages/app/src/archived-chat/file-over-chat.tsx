import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { useAndroidBack } from "@/components/picture-stage";
import { FilePanelLoading } from "@/file-panels/loading";
import { createLazyPanel } from "@/panels/lazy-panel";
import { fileTabLabel } from "@/panels/tab-labels";
import {
  createPaneFocusContextValue,
  PaneFocusProvider,
  PaneProvider,
  type PaneContextValue,
} from "@/panels/pane-context";
import { createWorkspaceFileTabTarget, type WorkspaceFileOpenRequest } from "@/workspace/file-open";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";

type FileTarget = Extract<WorkspaceTabTarget, { kind: "file" }>;

const LOADING_STYLE = { flex: 1, minHeight: 0 } as const;
// The pane pulls in CodeMirror, as in panels/file-panel.tsx.
const FilePane = createLazyPanel(
  async () => (await import("@/file-pane/pane")).FilePane,
  <View style={LOADING_STYLE}>
    <FilePanelLoading />
  </View>,
);
const NO_FILES: readonly FileTarget[] = [];
const noop = () => {};

export interface FilesOverChat {
  /** The one on top; null while the chat shows. */
  file: FileTarget | null;
  title: string | null;
  open: (target: WorkspaceTabTarget) => void;
  openFile: (request: WorkspaceFileOpenRequest) => void;
  close: () => void;
}

/** An archived workspace has no tabs, so a file its chat links to opens over the chat. */
export function useFilesOverChat(agentId: string, active: boolean): FilesOverChat {
  const [opened, setOpened] = useState({ agentId, files: NO_FILES });
  const files = opened.agentId === agentId ? opened.files : NO_FILES;
  const file = files.at(-1) ?? null;
  const open = useCallback(
    (target: WorkspaceTabTarget) => {
      if (target.kind !== "file") return;
      setOpened((current) => ({
        agentId,
        files: [...(current.agentId === agentId ? current.files : NO_FILES), target],
      }));
    },
    [agentId],
  );
  const openFile = useCallback(
    (request: WorkspaceFileOpenRequest) => open(createWorkspaceFileTabTarget(request.location)),
    [open],
  );
  const close = useCallback(
    () => setOpened((current) => ({ agentId, files: current.files.slice(0, -1) })),
    [agentId],
  );
  useAndroidBack(file !== null && active, close);
  return { file, title: file ? fileTabLabel(file.path) : null, open, openFile, close };
}

export function FileOverChat({
  workspace,
  agentId,
  root,
  files,
  file,
  active,
}: {
  workspace: WorkspaceRef;
  agentId: string;
  /** The chat's own folder, which its relative paths start from. */
  root: string;
  files: FilesOverChat;
  file: FileTarget;
  active: boolean;
}) {
  const [state, setState] = useState<JsonValue | undefined>(undefined);
  const { open, openFile, close } = files;
  const pane = useMemo<PaneContextValue>(
    () => ({
      workspace,
      host: "main",
      tabId: `archived-chat:${workspace.key}:${agentId}:file`,
      paneId: null,
      commands: {
        openTab: open,
        openPreferredTarget: open,
        closeCurrentTab: close,
        retargetCurrentTab: open,
        setCurrentTabState: setState,
        openFileInWorkspace: openFile,
        openImportSheet: noop,
      },
    }),
    [agentId, close, open, openFile, workspace],
  );
  const focus = useMemo(
    () => createPaneFocusContextValue({ isWorkspaceFocused: active, isPaneFocused: active }),
    [active],
  );
  return (
    <View style={styles.file} testID="archived-chat-file">
      <PaneProvider value={pane} target={file} state={state}>
        <PaneFocusProvider value={focus}>
          <FilePane
            serverId={file.serverId ?? workspace.serverId}
            workspaceId={null}
            workspaceRoot={file.serverId ? "" : root}
            location={file}
            navigationRevision={0}
          />
        </PaneFocusProvider>
      </PaneProvider>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  file: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.canvas,
  },
}));
