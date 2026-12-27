import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAppSettings } from "@/hooks/use-settings";
import { addSavedFile } from "@/offline-files/saver";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { useDownloadStore } from "@/stores/download-store";
import { useSessionStore } from "@/stores/session-store";

interface UseFileDownloadParams {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
}

/**
 * Returns a stable callback that downloads a single file by its workspace-relative path. Pass
 * `cwd` for a file outside the workspace. Shared by the file explorer tree and the git diff
 * pane so both surfaces download through the same download-store pipeline instead
 * of duplicating the plumbing: the HTTP token download over a direct TCP connection,
 * the session socket over anything else.
 */
export function useFileDownload({
  serverId,
  workspaceId,
  workspaceRoot,
}: UseFileDownloadParams): (input: { fileName: string; path: string; cwd?: string }) => void {
  const { t } = useTranslation();
  const daemons = useHosts();
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const daemonProfile = useMemo(
    () => daemons.find((daemon) => daemon.serverId === serverId),
    [daemons, serverId],
  );
  const normalizedWorkspaceRoot = useMemo(() => workspaceRoot.trim(), [workspaceRoot]);
  const workspaceScopeId = useMemo(
    () => workspaceId?.trim() || normalizedWorkspaceRoot,
    [normalizedWorkspaceRoot, workspaceId],
  );
  const requestFileDownloadToken = useCallback(
    async (path: string, root: string | null = normalizedWorkspaceRoot) => {
      if (!root) {
        throw new Error(t("workspace.fileExplorer.states.unavailable"));
      }
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.requestDownloadToken(root, path);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload;
    },
    [client, normalizedWorkspaceRoot, t],
  );
  const startDownload = useDownloadStore((state) => state.startDownload);
  const { settings, updateSettings } = useAppSettings();
  const { downloadAskWhere, downloadFolderUri } = settings;

  return useCallback(
    ({ fileName, path, cwd }) => {
      if (!workspaceScopeId) {
        return;
      }
      void startDownload({
        serverId,
        scopeId: workspaceScopeId,
        fileName,
        path,
        daemonProfile,
        activeConnectionId: getHostRuntimeStore().getSnapshot(serverId)?.activeConnectionId ?? null,
        requestFileDownloadToken: (targetPath) => requestFileDownloadToken(targetPath, cwd),
        saveCopy: (onProgress) =>
          addSavedFile({
            serverId,
            workspaceRoot: cwd ?? normalizedWorkspaceRoot,
            path,
            onProgress,
          }),
        destination: {
          askWhere: downloadAskWhere,
          folderUri: downloadFolderUri,
          onFolderPicked: (folderUri) => void updateSettings({ downloadFolderUri: folderUri }),
          onFolderGone: () => void updateSettings({ downloadFolderUri: null }),
        },
      });
    },
    [
      daemonProfile,
      downloadAskWhere,
      downloadFolderUri,
      normalizedWorkspaceRoot,
      requestFileDownloadToken,
      serverId,
      startDownload,
      updateSettings,
      workspaceScopeId,
    ],
  );
}
