import { useMemo } from "react";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";
import { useIsCompactFormFactor } from "@/constants/layout";
import { canOpenWith, openSavedFileWith } from "@/downloads/open-with";
import { useToast } from "@/contexts/toast-context";
import { revealWorkspaceExplorerEntry } from "@/file-explorer/workspace-tree";
import { useFileDownload } from "@/hooks/use-file-download";
import { useIsLocalDaemon } from "@/hooks/use-is-local-daemon";
import { fetchDeviceCopy } from "@/offline-files/device-copy";
import { useSessionStore } from "@/stores/session-store";
import { openExplorerSidebarView } from "@/workspace-tabs/explorer-sidebar";
import type { WorkspaceRef } from "@/workspace/ref";
import {
  hasDesktopDefaultAppBridge,
  openDesktopTarget,
  openInDesktopDefaultApp,
  useDesktopOpenTargets,
} from "@/workspace/desktop-open-targets";
import {
  createWorkspaceFileCommands,
  type WorkspaceFileActionFailure,
  type WorkspaceFileCommands,
} from "./internal/commands";

const FAILURE_KEYS = {
  copy: "workspace.tabs.toasts.copyFailed",
  revealInFileManager: "workspace.fileExplorer.errors.revealFailed",
  openInDefaultApp: "workspace.fileActions.openInDefaultAppFailed",
  openWith: "downloads.failed",
  outsideWorkspace: "workspace.fileActions.outsideWorkspace",
  notFoundInFiles: "workspace.fileActions.notFoundInFiles",
} as const satisfies Record<WorkspaceFileActionFailure, string>;

const COPIED_LABEL_KEYS = {
  path: "workspace.fileActions.pathCopiedLabel",
  relativePath: "workspace.fileActions.relativePathCopiedLabel",
} as const;

export type WorkspaceFileScope =
  | {
      workspace: WorkspaceRef;
      workspaceRoot: string;
    }
  | {
      workspace: null;
      serverId: string;
      workspaceRoot: string;
    };

export type WorkspaceFileActionsInput = WorkspaceFileScope & {
  /** Runs before the Explorer opens, so a sheet covering it can close. */
  onRevealInFiles?: () => void;
};

/**
 * What a user can do with a file or folder named by path: one workspace's paths, whether they come
 * from the Files tree, a diff, a tab, or a link in chat.
 */
export function useWorkspaceFileActions(input: WorkspaceFileActionsInput): WorkspaceFileCommands {
  const { workspace, workspaceRoot, onRevealInFiles } = input;
  const serverId = input.workspace ? input.workspace.serverId : input.serverId;
  const { t } = useTranslation();
  const toast = useToast();
  const isCompact = useIsCompactFormFactor();
  const root = workspaceRoot.trim();
  const homeDirectory = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.homeDirectory ?? null,
  );
  const isLocalDaemon = useIsLocalDaemon(serverId);
  const { targets } = useDesktopOpenTargets({ isLocalExecution: isLocalDaemon });
  const fileManager = targets.find((target) => target.kind === "file-manager");
  const canOpenInDefaultApp = isLocalDaemon && hasDesktopDefaultAppBridge();
  const downloadFile = useFileDownload({
    serverId,
    workspaceId: workspace?.workspaceId,
    workspaceRoot: root,
  });

  return useMemo(
    () =>
      createWorkspaceFileCommands({
        workspaceRoot: root,
        homeDirectory,
        fileManager: fileManager
          ? {
              name: fileManager.label,
              reveal: (filePath) =>
                openDesktopTarget({ editorId: fileManager.id, workspacePath: root, filePath }),
            }
          : null,
        defaultApp: canOpenInDefaultApp ? openInDesktopDefaultApp : null,
        openWith: canOpenWith
          ? async (filePath) => openSavedFileWith(await fetchDeviceCopy(serverId, filePath))
          : null,
        writeClipboard: async (text) => {
          await Clipboard.setStringAsync(text);
        },
        notifyCopied: (what) => toast.copied(t(COPIED_LABEL_KEYS[what])),
        notifyFailure: (failure, cause) =>
          toast.error(
            failure !== "copy" && cause instanceof Error ? cause.message : t(FAILURE_KEYS[failure]),
          ),
        download: ({ cwd, path, fileName }) => downloadFile({ cwd, path, fileName }),
        revealInFiles: workspace
          ? (relativePath) => {
              onRevealInFiles?.();
              openExplorerSidebarView({
                isCompact,
                workspaceKey: workspace.key,
                view: "files",
              });
              return revealWorkspaceExplorerEntry({ workspace, workspaceRoot: root }, relativePath);
            }
          : null,
      }),
    [
      canOpenInDefaultApp,
      downloadFile,
      fileManager,
      homeDirectory,
      isCompact,
      onRevealInFiles,
      root,
      serverId,
      t,
      toast,
      workspace,
    ],
  );
}
