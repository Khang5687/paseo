import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { getFileNameFromPath } from "@/attachments/utils";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useFileHandle, useFileHandleSnapshot } from "@/file-panels/file";
import { FilePanelLoading } from "@/file-panels/loading";
import { FilePanelPicker, useFilePanelChoice } from "@/file-panels";
import type { MediaMoment } from "@/file-panels/media-player/types";
import { FilePanelView } from "@/file-panels/view";
import { resolveFilePreviewReadTarget } from "@/file-explorer/preview-target";
import { FileCard } from "./file-card";
import { canOpenWith } from "@/downloads/open-with";
import { useFileDownload } from "@/hooks/use-file-download";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import { useAppSettings } from "@/hooks/use-settings";
import { useHostCopy } from "@/offline-files/host-copy";
import { fetchDeviceCopy } from "@/offline-files/device-copy";
import { useDownloadSaved } from "@/offline-files/use-download-saved";
import { useOfflineFiles, type OfflineFile } from "@/offline-files/store";
import { useHostRuntimeConnectionStatus, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { getComponentMountKey } from "@/panels/panel-instance-attributes";
import { saysNoSuchFile } from "@/utils/error-messages";
import { buildAbsoluteExplorerPath } from "@/utils/explorer-paths";
import { OfflineCopyBar } from "@/offline-files/copy-bar";
import type { WorkspaceFileLocation } from "@/workspace/file-open";

/**
 * The file tab: stats the file, picks its panel and mounts it. The panel reads, saves and shows
 * its own loading; the tab only knows the file exists, its kind, and whether the panel has
 * unsaved changes.
 */
// oxlint-disable-next-line complexity
export function FilePane({
  serverId,
  workspaceId,
  workspaceRoot,
  location,
  navigationRevision,
}: {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
  location: WorkspaceFileLocation;
  navigationRevision: number;
}) {
  const { t } = useTranslation();
  const connectionStatus = useHostRuntimeConnectionStatus(serverId);
  const isHostUnavailable = connectionStatus === "offline" || connectionStatus === "error";
  const root = workspaceRoot.trim();
  const path = location.path.trim();
  const target = useMemo(
    () => (path ? resolveFilePreviewReadTarget({ path, workspaceRoot: root }) : null),
    [path, root],
  );
  const downloadFile = useFileDownload({
    serverId,
    workspaceId,
    workspaceRoot: target?.cwd ?? root,
  });
  const handleDownload = useCallback(() => {
    if (target) {
      downloadFile({ fileName: fileNameOf(path), path: target.path });
    }
  }, [downloadFile, path, target]);
  const absolutePath = useMemo(
    () => buildAbsoluteExplorerPath({ workspaceRoot: root, entryPath: path }),
    [path, root],
  );
  // A hidden tab or a backgrounded app stops observing; observing again reports what changed.
  const isActive = useRetainedPanelActive();
  const isAppVisible = useAppActivelyVisible();
  const { offlineCopy, hostCopy } = useOfflineStandIn({
    serverId,
    absolutePath,
    connected: !isHostUnavailable,
    hasTarget: target !== null,
  });
  const { settings } = useAppSettings();
  const handle = useFileHandle({
    serverId,
    target,
    absolutePath,
    observing: isActive && isAppVisible,
    offlineCopy,
  });
  const snapshot = useFileHandleSnapshot(handle);
  const getDeviceCopy = useCallback(
    async () => offlineCopy ?? (await fetchDeviceCopy(serverId, absolutePath)),
    [absolutePath, offlineCopy, serverId],
  );
  const handleSavedDownload = useDownloadSaved(offlineCopy);
  const targetKey = target ? `${target.cwd}:${target.path}` : null;
  const mediaMoment = useMediaMoment(targetKey);
  const { panel, oversized, choice } = useFilePanelChoice({
    serverId,
    targetKey,
    path,
    fileKind: snapshot.status === "ready" ? snapshot.kind : null,
    fileSize: snapshot.status === "ready" ? snapshot.size : null,
    presentable: isActive,
    lineNavigation: location.lineStart ? navigationRevision : null,
  });
  const panelLocation = useMemo(
    () => ({
      lineStart: location.lineStart,
      lineEnd: location.lineEnd,
      path,
    }),
    [location.lineEnd, location.lineStart, path],
  );

  const handsOff = canOpenWith && snapshot.status === "ready" && !panel;
  const offlineBar = <OfflineCopyBarFor entry={offlineCopy} actions={!handsOff} />;
  let body;
  // A file that is on the screen stays there while the host is away.
  if (hostCopy === "tooLarge" && snapshot.status !== "ready") {
    body = (
      <Text style={styles.errorText}>
        {t("offlineFiles.tooLarge", { size: settings.offlineFilesMaxFileMb })}
      </Text>
    );
  } else if (
    isHostUnavailable &&
    snapshot.status !== "ready" &&
    !offlineCopy &&
    target &&
    hostCopy !== "loading"
  ) {
    body = <Text style={styles.errorText}>{t("workspace.terminal.hostDisconnected")}</Text>;
  } else if (
    !handle ||
    snapshot.status === "loading" ||
    (hostCopy === "loading" && snapshot.status !== "ready")
  ) {
    return (
      <View style={styles.container} testID="workspace-file-pane">
        <FilePanelLoading />
      </View>
    );
  } else if (snapshot.status === "missing" || snapshot.status === "error") {
    body = (
      <>
        <Text style={styles.errorText}>
          {snapshot.status === "error" && !saysNoSuchFile(snapshot.error)
            ? snapshot.error
            : t("panels.file.notFound")}
        </Text>
        <Button variant="outline" onPress={handle.retry}>
          {t("common.actions.retry")}
        </Button>
      </>
    );
  } else if (!panel) {
    body = (
      <FileCard
        serverId={serverId}
        path={absolutePath}
        fileName={fileNameOf(path)}
        size={snapshot.size}
        oversized={oversized}
        getFile={getDeviceCopy}
        onDownload={offlineCopy ? handleSavedDownload : handleDownload}
      />
    );
  } else {
    const panelMountKey = panel.builtin
      ? `${panel.id}:${targetKey}`
      : `${panel.id}:${targetKey}:${getComponentMountKey(panel.contribution.Component)}`;
    return (
      <View style={styles.container} testID="workspace-file-pane">
        {offlineBar}
        <FilePanelPicker choice={choice} />
        <FilePanelView
          key={panelMountKey}
          panel={panel}
          file={handle.file}
          params={panelLocation}
          revision={navigationRevision}
          openStream={handle.openStream}
          mediaMoment={mediaMoment}
          suspendPendingSave={handle.holdWrites}
        />
      </View>
    );
  }
  return (
    <View style={styles.container} testID="workspace-file-pane">
      {offlineBar}
      <View style={styles.centerState}>{body}</View>
    </View>
  );
}

/** One per file and tab, so it outlives the panel, which goes when the file comes another way. */
function useMediaMoment(file: string | null): MediaMoment {
  return useMemo(() => ({ file, time: 0, playing: false }), [file]);
}

function fileNameOf(path: string): string {
  return getFileNameFromPath(path) ?? path;
}

/**
 * With the host offline, a saved copy stands in for the file: this device's own, else the one
 * another host keeps.
 */
function useOfflineStandIn(input: {
  serverId: string;
  absolutePath: string;
  connected: boolean;
  hasTarget: boolean;
}) {
  const { serverId, absolutePath, hasTarget } = input;
  const hostConnected = useHostRuntimeIsConnected(serverId);
  const online = input.connected && hostConnected;
  const offlineFiles = useOfflineFiles();
  const offlineCopy = useMemo(
    () =>
      online
        ? null
        : (offlineFiles?.find(
            (entry) => entry.serverId === serverId && entry.path === absolutePath,
          ) ?? null),
    [absolutePath, offlineFiles, online, serverId],
  );
  const hostCopy = useHostCopy({
    serverId,
    path: absolutePath,
    enabled: !online && offlineFiles !== null && !offlineCopy && hasTarget,
  });
  return { offlineCopy, hostCopy };
}

function OfflineCopyBarFor({ entry, actions }: { entry: OfflineFile | null; actions: boolean }) {
  return entry ? <OfflineCopyBar entry={entry} actions={actions} /> : null;
}

/**
 * A saved copy on its own, outside any workspace: the Saved screen's file view. It always reads
 * this device's copy, so it opens with every host asleep. The caller provides the pane context.
 */
export function SavedFilePane({
  entry,
  lineStart,
  lineEnd,
}: {
  entry: OfflineFile;
  lineStart?: number;
  lineEnd?: number;
}) {
  const { t } = useTranslation();
  const target = useMemo(() => resolveFilePreviewReadTarget({ path: entry.path }), [entry.path]);
  const handle = useFileHandle({
    serverId: entry.serverId,
    target,
    absolutePath: entry.path,
    observing: true,
    offlineCopy: entry,
  });
  const snapshot = useFileHandleSnapshot(handle);
  const targetKey = target ? `${target.cwd}:${target.path}` : null;
  const mediaMoment = useMediaMoment(targetKey);
  const { panel, choice } = useFilePanelChoice({
    serverId: entry.serverId,
    targetKey,
    path: entry.path,
    fileKind: snapshot.status === "ready" ? snapshot.kind : null,
    presentable: true,
    // One screen shows one line; another link opens another screen.
    lineNavigation: lineStart ? 0 : null,
  });
  const params = useMemo(
    () => ({ path: entry.path, lineStart, lineEnd }),
    [entry.path, lineEnd, lineStart],
  );
  const getEntry = useCallback(() => Promise.resolve(entry), [entry]);
  const download = useDownloadSaved(entry);

  const handsOff = canOpenWith && snapshot.status === "ready" && !panel;
  let body;
  if (!handle || snapshot.status === "loading") {
    body = <FilePanelLoading />;
  } else if (snapshot.status === "missing" || snapshot.status === "error") {
    body = (
      <View style={styles.centerState}>
        <Text style={styles.errorText}>
          {snapshot.status === "error" && !saysNoSuchFile(snapshot.error)
            ? snapshot.error
            : t("panels.file.notFound")}
        </Text>
      </View>
    );
  } else if (!panel) {
    body = (
      <View style={styles.centerState}>
        <FileCard
          serverId={entry.serverId}
          path={entry.path}
          fileName={fileNameOf(entry.path)}
          size={snapshot.size}
          getFile={getEntry}
          onDownload={canOpenWith ? download : undefined}
        />
      </View>
    );
  } else {
    const panelMountKey = panel.builtin
      ? `${panel.id}:${targetKey}`
      : `${panel.id}:${targetKey}:${getComponentMountKey(panel.contribution.Component)}`;
    body = (
      <>
        <FilePanelPicker choice={choice} />
        <FilePanelView
          key={panelMountKey}
          panel={panel}
          file={handle.file}
          params={params}
          revision={0}
          openStream={handle.openStream}
          mediaMoment={mediaMoment}
        />
      </>
    );
  }
  return (
    <View style={styles.container} testID="saved-file-pane">
      <OfflineCopyBar entry={entry} actions={!handsOff} />
      {body}
    </View>
  );
}
const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    backgroundColor: theme.colors.canvas,
  },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  mutedText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
