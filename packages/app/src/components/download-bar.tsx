import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import Check from "lucide-react-native/icons/check";
import X from "lucide-react-native/icons/x";
import XCircle from "lucide-react-native/icons/circle-x";
import { Button } from "@/components/ui/button";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { HEADER_INNER_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import { getIsElectronMac } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import {
  canInstallPackage,
  installPackageUri,
  installSavedPackage,
} from "@/downloads/install-package";
import { canOpenWith, openSavedFileWith, openWith } from "@/downloads/open-with";
import { canRevealSavedFile, revealSavedFile } from "@/downloads/reveal-file";
import { useHasFilePanel } from "@/file-panels";
import { OVERLAY_Z } from "@/lib/overlay-root";
import { getOfflineFile, useOfflineFiles, type OfflineFile } from "@/offline-files/store";
import { useDownloadStore, type Download } from "@/stores/download-store";
import { SPACING, type Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";
import { buildSavedFileRoute } from "@/utils/host-routes";

const AUTO_DISMISS_DELAY = 3000;
// Long enough to reach Open, Install or "Show in folder", or to read why a download failed.
const ACTION_DISMISS_DELAY = 8000;

const FOLDER_PROBLEM_NOTE = {
  gone: "downloads.folderGone",
  silent: "downloads.folderSilent",
} as const;

const ThemedCheck = withUnistyles(Check);
const ThemedXCircle = withUnistyles(XCircle);
const successIcon = (theme: Theme) => ({ color: theme.colors.primary });
const errorIcon = (theme: Theme) => ({ color: theme.colors.destructive });

function getNoteText(download: Download, t: TFunction): string {
  if (download.status === "error") {
    return `${download.fileName} · ${download.message ?? t("common.states.downloadFailed")}`;
  }
  if (download.saved) return t("downloads.savedNote", { fileName: download.fileName });
  if (download.savedTo && download.folderProblem) {
    return t(FOLDER_PROBLEM_NOTE[download.folderProblem], { where: download.savedTo });
  }
  // A phone's note is one short line beside its button, so the place comes before the name.
  if (download.savedTo && download.openWith) {
    return `${t("downloads.savedTo", { where: download.savedTo })} · ${download.fileName}`;
  }
  return `${download.fileName} · ${
    download.savedTo
      ? t("downloads.savedTo", { where: download.savedTo })
      : t("common.states.downloadComplete")
  }`;
}

/** The owner has to be able to read what went wrong. An error may be any text, so it has a limit. */
function getNoteLines({ status, folderProblem }: Download): number | undefined {
  if (status === "error") return 3;
  return folderProblem ? undefined : 1;
}

function useActiveDownload(): Download | undefined {
  return useDownloadStore((state) =>
    state.activeDownloadId ? state.downloads.get(state.activeDownloadId) : undefined,
  );
}

/** A phone screen shows the download strip under its header, so a floating header stops floating. */
export function useDownloadStripShown(): boolean {
  const isCompact = useIsCompactFormFactor();
  const hasDownload = useDownloadStore((state) => state.activeDownloadId !== null);
  return isCompact && hasDownload;
}

/**
 * The one download the app is showing: name and percent while it runs, then a short note with what
 * the file can do next. A wide window shows it as a box over the content under the header. A phone
 * shows it as a strip in its own row under the screen header (`DownloadStrip`), which pushes the
 * screen down instead of covering it. Either way it is in view on every screen, so a download
 * started from a chat stays in view when the owner leaves the chat.
 */
export function DownloadBar() {
  const insets = useSafeAreaInsets();
  const isCompact = useIsCompactFormFactor();
  const download = useActiveDownload();
  const dismissDownload = useDownloadStore((state) => state.dismissDownload);

  const staysLonger = Boolean(
    download?.saved || download?.revealPath || download?.openWith || download?.status === "error",
  );
  useEffect(() => {
    if (!download || download.status === "downloading") return;
    const timeout = setTimeout(
      () => dismissDownload(download.id),
      staysLonger ? ACTION_DISMISS_DELAY : AUTO_DISMISS_DELAY,
    );
    return () => clearTimeout(timeout);
  }, [download, dismissDownload, staysLonger]);

  // A centered box, so it leaves the sidebar alone.
  const containerStyle = useMemo(
    () => [styles.containerFloating, { top: insets.top + HEADER_INNER_HEIGHT + SPACING[2] }],
    [insets.top],
  );

  if (!download || isCompact) return null;

  return (
    <View style={containerStyle} pointerEvents="box-none">
      <DownloadRow download={download} floating onDismiss={dismissDownload} />
    </View>
  );
}

// Several phone headers can be mounted at once: screens under a pushed one, kept workspaces. The
// strip shows under the newest active one only, so there is one strip and it is on screen. A sheet
// covers those headers, also one that mounts again after the sheet opened, so a sheet goes first.
interface StripSlot {
  id: number;
  inSheet: boolean;
}

const useStripSlots = create<{ slots: StripSlot[] }>(() => ({ slots: [] }));
let lastStripSlot = 0;

function stripOwner(slots: StripSlot[]): number | undefined {
  const inSheets = slots.filter((slot) => slot.inSheet);
  return (inSheets.at(-1) ?? slots.at(-1))?.id;
}

function useOwnsStrip(active: boolean, inSheet: boolean): boolean {
  const [id] = useState(() => ++lastStripSlot);
  useEffect(() => {
    if (!active) return;
    useStripSlots.setState((state) => ({ slots: [...state.slots, { id, inSheet }] }));
    return () => {
      useStripSlots.setState((state) => ({ slots: state.slots.filter((slot) => slot.id !== id) }));
    };
  }, [active, id, inSheet]);
  return useStripSlots((state) => stripOwner(state.slots) === id);
}

/**
 * The phone's download strip: a full-width row under the header it sits in. In a sheet it takes the
 * way to close that sheet, which would stay on top of the screen that Open goes to.
 */
export function DownloadStrip({ leaveSheet }: { leaveSheet?: () => void }) {
  const isCompact = useIsCompactFormFactor();
  const ownsStrip = useOwnsStrip(useRetainedPanelActive() && isCompact, leaveSheet !== undefined);
  const download = useActiveDownload();
  const dismissDownload = useDownloadStore((state) => state.dismissDownload);
  if (!download || !ownsStrip) return null;
  return (
    <DownloadRow
      download={download}
      floating={false}
      onDismiss={dismissDownload}
      leaveSheet={leaveSheet}
    />
  );
}

function DownloadRow({
  download,
  floating,
  onDismiss,
  leaveSheet,
}: {
  download: Download;
  floating: boolean;
  onDismiss: (id: string) => void;
  leaveSheet?: () => void;
}) {
  return download.status === "downloading" ? (
    <DownloadProgressRow download={download} floating={floating} />
  ) : (
    <DownloadNoteRow
      download={download}
      floating={floating}
      onDismiss={onDismiss}
      leaveSheet={leaveSheet}
    />
  );
}

function DownloadProgressRow({ download, floating }: { download: Download; floating: boolean }) {
  const { t } = useTranslation();
  const percent = download.progress ? Math.round(download.progress.percent * 100) : null;
  const value = useMemo(
    () => (percent === null ? undefined : { min: 0, max: 100, now: percent }),
    [percent],
  );
  return (
    <View
      style={floating ? styles.barFloating : styles.bar}
      testID="download-bar"
      accessibilityRole="progressbar"
      accessibilityLabel={download.fileName}
      accessibilityValue={value}
    >
      <View style={styles.row}>
        <Text style={styles.fileName} numberOfLines={1}>
          {download.fileName}
        </Text>
        <Text style={styles.percent} testID="download-bar-percent">
          {percent === null ? t("common.states.starting") : `${percent}%`}
        </Text>
      </View>
      <View style={styles.track}>
        <View style={[styles.fill, { width: `${percent ?? 0}%` }]} />
      </View>
    </View>
  );
}

/** The Saved copy a note is about, once the index of saved files has loaded. */
function useSavedFile(saved: Download["saved"]): OfflineFile | null {
  const files = useOfflineFiles();
  return useMemo(
    () =>
      (saved &&
        files?.find((file) => file.serverId === saved.serverId && file.path === saved.path)) ??
      null,
    [files, saved],
  );
}

function DownloadNoteRow({
  download,
  floating,
  onDismiss,
  leaveSheet,
}: {
  download: Download;
  floating: boolean;
  onDismiss: (id: string) => void;
  leaveSheet?: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { id, saved, revealPath, fileName } = download;
  const noteLines = getNoteLines(download);
  const savedFile = useSavedFile(saved);
  const shownByPaseo = useHasFilePanel(download.serverId, savedFile);
  const handOff = download.openWith;
  const installs = Boolean(saved || handOff) && canInstallPackage(fileName);
  // A file Paseo cannot show has one thing to do next: the app that can.
  const opensElsewhere = canOpenWith && !installs && (handOff || (savedFile && !shownByPaseo));

  const dismiss = useCallback(() => onDismiss(id), [id, onDismiss]);
  const open = useCallback(() => {
    if (!saved) return;
    onDismiss(id);
    leaveSheet?.();
    router.navigate(buildSavedFileRoute(saved));
  }, [id, leaveSheet, onDismiss, saved]);
  const install = useCallback(async () => {
    onDismiss(id);
    try {
      if (handOff) {
        await installPackageUri(handOff.uri);
        return;
      }
      if (!saved) return;
      const file = await getOfflineFile(saved.serverId, saved.path);
      if (!file) throw new Error(t("downloads.installFailed"));
      await installSavedPackage(file);
    } catch {
      toast.error(t("downloads.installFailed"));
    }
  }, [handOff, id, onDismiss, saved, t, toast]);
  const openElsewhere = useCallback(async () => {
    onDismiss(id);
    try {
      if (handOff) await openWith(handOff);
      else if (savedFile) await openSavedFileWith(savedFile);
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }, [handOff, id, onDismiss, savedFile, toast]);
  const reveal = useCallback(() => {
    if (revealPath) void revealSavedFile(revealPath);
  }, [revealPath]);

  return (
    <View
      style={floating ? styles.barFloating : styles.bar}
      testID="download-note"
      accessibilityRole="alert"
    >
      <View style={noteLines === 1 ? styles.row : styles.longRow}>
        {download.status === "error" ? (
          <ThemedXCircle size={14} uniProps={errorIcon} />
        ) : (
          <ThemedCheck size={14} uniProps={successIcon} />
        )}
        <Text style={styles.noteText} numberOfLines={noteLines} testID="download-note-text">
          {getNoteText(download, t)}
        </Text>
        {opensElsewhere ? (
          <Button
            variant="default"
            size="sm"
            onPress={openElsewhere}
            testID="download-note-open-with"
          >
            {t("downloads.openWith")}
          </Button>
        ) : null}
        {saved && !opensElsewhere ? (
          <Button variant="ghost" size="sm" onPress={open} testID="download-note-open">
            {t("downloads.open")}
          </Button>
        ) : null}
        {installs ? (
          <Button variant="default" size="sm" onPress={install} testID="download-note-install">
            {t("downloads.install")}
          </Button>
        ) : null}
        {revealPath && canRevealSavedFile() ? (
          <Button variant="ghost" size="sm" onPress={reveal} testID="download-bar-reveal">
            {getIsElectronMac() ? t("downloads.showInFinder") : t("downloads.showInFolder")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          leftIcon={X}
          onPress={dismiss}
          accessibilityLabel={t("common.actions.dismiss")}
          testID="download-note-dismiss"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  containerFloating: {
    position: "absolute",
    left: theme.spacing[4],
    right: theme.spacing[4],
    zIndex: OVERLAY_Z.toast,
    alignItems: "center",
  },
  bar: {
    backgroundColor: theme.colors.surface1,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  barFloating: {
    width: "100%",
    maxWidth: 560,
    overflow: "hidden",
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    ...theme.shadow.md,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 32,
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[2],
  },
  longRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: 32,
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[2],
  },
  fileName: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  percent: {
    paddingRight: theme.spacing[2],
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
  noteText: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  track: {
    height: 2,
    backgroundColor: theme.colors.surface2,
  },
  fill: {
    height: "100%",
    backgroundColor: theme.colors.primary,
  },
}));
