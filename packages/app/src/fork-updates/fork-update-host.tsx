import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { AppState, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarCalloutDescriptionText,
  type SidebarCalloutAction,
} from "@/components/sidebar-callout";
import { useSidebarCallouts } from "@/contexts/sidebar-callout-context";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore } from "@/stores/session-store";
import { ForkUpdateCardProgress } from "./card-progress";
import {
  describeForkUpdateCard,
  describeForkUpdateFailure,
  formatForkBuildLabel,
  formatOwnForkBuildLabel,
  forkUpdateCardDismissalKey,
  FORK_UPDATE_CALLOUT_ID,
  type ForkBuildIdentity,
  type ForkUpdateCard,
  type ForkUpdateCardAction,
  type ForkUpdateDownload,
} from "./model";
import {
  cancelForkDownload,
  loadOwnForkBuild,
  openForkWhatsNew,
  refreshForkUpdates,
  retryForkDownload,
  startForkUpdate,
  syncPhoneDownload,
  useForkUpdatesStore,
} from "./store";
import { useOpenBariStore } from "./use-open-baristore";
import { ForkWhatsNewSheet } from "./whats-new-sheet";

// Fork-only (Khang5687/paseo): asks the build host about new fork builds and shows the sidebar
// Update card. See docs/fork-updates.md.

const REFRESH_MS = 10 * 60_000;
const LAST_BUILD_KEY = "fork-updates:last-build";
// Above the store app's update card (200): a fork build never gets that one anyway.
const CALLOUT_PRIORITY = 300;
// The "Update ready" note goes by itself; the card and the dot on ☰ keep the update waiting.
const READY_NOTE_MS = 6_000;

/** Build summary for the card: "Build Nov 30 · 08:56 · 15 changes". */
export function useForkBuildSummary(): string | null {
  const { t } = useTranslation();
  const source = useForkUpdatesStore((state) => state.source);
  if (!source?.status.newest) return null;
  const build = formatForkBuildLabel(source.status.newest.builtAt);
  if (source.partialChanges) return t("forkUpdates.summaryNoCount", { build });
  return t("forkUpdates.summary", {
    build,
    changes: t("forkUpdates.changes", { count: source.status.changes.length }),
  });
}

export function ForkUpdateHost() {
  const own = useForkUpdatesStore((state) => state.own);
  // Hosts that can answer: refresh when one connects.
  const feedHosts = useSessionStore((state) =>
    Object.entries(state.sessions)
      .filter(
        ([, session]) => session.client?.isConnected && session.serverInfo?.features?.forkUpdates,
      )
      .map(([serverId]) => serverId)
      .sort()
      .join(","),
  );

  useEffect(() => {
    void loadOwnForkBuild();
  }, []);

  useEffect(() => {
    // An iPhone or iPad hears of updates from GitHub, with or without a host.
    if (!own || (own.platform !== "ios" && !feedHosts)) return;
    void refreshForkUpdates();
    const interval = setInterval(() => void refreshForkUpdates(), REFRESH_MS);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refreshForkUpdates();
    });
    return () => {
      clearInterval(interval);
      subscription.remove();
    };
  }, [own, feedHosts]);

  useUpdatedToast();
  useReadyNote();
  useForkUpdateCallout();

  return own ? <ForkWhatsNewSheet /> : null;
}

/** Reads the store itself: the feed can answer while the toast is already up. */
function UpdatedToastText({ build }: { build: ForkBuildIdentity }) {
  const { t } = useTranslation();
  const status = useForkUpdatesStore((state) => state.source?.status ?? null);
  return (
    <Text style={styles.toastText}>
      {t("forkUpdates.updatedToast", { build: formatOwnForkBuildLabel(build, status) })}
    </Text>
  );
}

/** "Updated to build Nov 30 · 08:56" once, the first time a new build opens. */
function useUpdatedToast() {
  const toast = useToast();
  const build = useForkUpdatesStore((state) => state.own?.build ?? null);

  useEffect(() => {
    if (!build) return;
    let cancelled = false;
    void (async () => {
      const last = await AsyncStorage.getItem(LAST_BUILD_KEY).catch(() => null);
      if (cancelled || last === build.sha) return;
      await AsyncStorage.setItem(LAST_BUILD_KEY, build.sha).catch(() => undefined);
      // The first fork build with this feature has no earlier one to compare with.
      if (last === null) return;
      toast.show(<UpdatedToastText build={build} />);
    })();
    return () => {
      cancelled = true;
    };
  }, [build, toast]);
}

/**
 * "Update ready · Install" for a few seconds when a download this app watched finishes. An update
 * that was ready when the app opened gets only the card and the dot.
 */
function useReadyNote() {
  const { t } = useTranslation();
  const toast = useToast();
  const kind = useForkUpdatesStore((state) => state.download.kind);
  const previous = useRef(kind);

  useEffect(() => {
    const finished = previous.current === "downloading" && kind === "ready";
    previous.current = kind;
    if (!finished) return;
    return toast.show(
      <View style={styles.noteRow}>
        <Text style={styles.toastText}>{t("forkUpdates.card.readyTitle")}</Text>
        <Button
          size="sm"
          variant="default"
          onPress={installFromNote}
          testID="fork-update-note-install"
        >
          {t("forkUpdates.actions.install")}
        </Button>
      </View>,
      { layout: "action", durationMs: READY_NOTE_MS, testID: "fork-update-ready-note" },
    );
  }, [kind, t, toast]);
}

function installFromNote() {
  void startForkUpdate();
}

// The card only changes when the download's kind does; the bar and the MB read the store.
const DOWNLOADING_CANCELLABLE: ForkUpdateDownload = {
  kind: "downloading",
  percent: 0,
  receivedBytes: 0,
  totalBytes: 0,
  cancellable: true,
};
const DOWNLOADING_FIXED: ForkUpdateDownload = { ...DOWNLOADING_CANCELLABLE, cancellable: false };

function withoutProgress(download: ForkUpdateDownload): ForkUpdateDownload {
  if (download.kind !== "downloading") return download;
  return download.cancellable ? DOWNLOADING_CANCELLABLE : DOWNLOADING_FIXED;
}

function useForkUpdateCallout() {
  const { t } = useTranslation();
  const callouts = useSidebarCallouts();
  const openBariStore = useOpenBariStore();
  const own = useForkUpdatesStore((state) => state.own);
  const updateAvailable = useForkUpdatesStore(
    (state) => state.source?.status.updateAvailable ?? false,
  );
  const download = useForkUpdatesStore((state) => withoutProgress(state.download));
  const install = useForkUpdatesStore((state) => state.install);
  const prefetch = useForkUpdatesStore((state) => state.prefetch);
  const summary = useForkBuildSummary();
  // GitHub mode (a fork Mac that is not the owner's): Restart stops the agents with the app.
  const github = useForkUpdatesStore((state) => state.source?.serverId === null);
  const newestBuildId = useForkUpdatesStore((state) => state.source?.status.newest?.id ?? null);

  const card = useMemo(
    () =>
      own
        ? describeForkUpdateCard({
            platform: own.platform,
            updateAvailable,
            download,
            install,
            prefetch,
          })
        : null,
    [download, install, own, prefetch, updateAvailable],
  );

  useEffect(() => {
    if (!card) return;
    // Only the error cards close; a closed one stays closed for that failure of that build.
    const dismissalKey = forkUpdateCardDismissalKey(card, newestBuildId);
    const line = cardDescription(card, summary ?? "", github, t);
    // While it downloads, What's new and Cancel sit in the progress row, beside the MB.
    const downloading = card.kind === "downloading";
    return callouts.show({
      id: FORK_UPDATE_CALLOUT_ID,
      priority: CALLOUT_PRIORITY,
      dismissible: dismissalKey !== null,
      dismissalKey: dismissalKey ?? undefined,
      variant:
        card.kind === "downloadFailed" ||
        card.kind === "macDownloadFailed" ||
        card.kind === "installFailed" ||
        card.kind === "rolledBack"
          ? "error"
          : "default",
      title: cardTitle(card, github, t),
      description: downloading ? (
        <ForkUpdateCardProgress summary={line} />
      ) : (
        cardBody(card, line, t)
      ),
      actions: downloading
        ? []
        : card.actions.map((action, index) => cardAction(action, index, openBariStore, t)),
      testID: "fork-update-callout",
    });
  }, [callouts, card, github, newestBuildId, openBariStore, summary, t]);
}

/** The card's text; a failed update adds why and, on the Mac, where its log is. */
function cardBody(card: ForkUpdateCard, line: string, t: TFunction): ReactNode {
  if (card.kind !== "installFailed" && card.kind !== "macDownloadFailed") return line;
  const reason = describeForkUpdateFailure(card.message).reason;
  return (
    <View style={styles.description}>
      <SidebarCalloutDescriptionText>{line}</SidebarCalloutDescriptionText>
      {reason ? (
        <Text style={styles.logPath} selectable testID="fork-update-failure-reason">
          {reason}
        </Text>
      ) : null}
      {card.logPath ? (
        <Text style={styles.logPath} selectable testID="fork-update-log-path">
          {t("forkUpdates.card.logPath", { path: card.logPath })}
        </Text>
      ) : null}
    </View>
  );
}

function cardTitle(card: ForkUpdateCard, github: boolean, t: TFunction): string {
  switch (card.kind) {
    case "phoneReady":
    case "macReady":
      return t("forkUpdates.card.readyTitle");
    case "waitingWifi":
      return t("forkUpdates.card.waitingWifiTitle");
    case "waitingTap":
    case "iosAvailable":
      return t("forkUpdates.card.waitingTapTitle");
    case "downloading":
      return t("forkUpdates.card.downloadingTitle");
    case "macDownloading":
      return t("forkUpdates.card.macDownloadingTitle");
    case "macWaitingCharger":
      return t("forkUpdates.card.macWaitingChargerTitle");
    case "downloadFailed":
    case "macDownloadFailed":
      return t("forkUpdates.card.downloadFailedTitle");
    case "installing":
      return github
        ? t("forkUpdates.card.installingGithubTitle")
        : t("forkUpdates.card.installingTitle");
    case "installFailed":
      return t("forkUpdates.card.installFailedTitle");
    case "rolledBack":
      return t("forkUpdates.card.rolledBackTitle");
  }
}

function cardDescription(
  card: ForkUpdateCard,
  summary: string,
  github: boolean,
  t: TFunction,
): string {
  switch (card.kind) {
    case "phoneReady":
      return t("forkUpdates.card.phoneReady", { summary });
    case "macReady":
      return github
        ? t("forkUpdates.card.macReadyGithub", { summary })
        : t("forkUpdates.card.macReady", { summary });
    case "installing":
      return github ? t("forkUpdates.card.installingGithub") : t("forkUpdates.card.installing");
    // The error cards say one plain line, then the last log line and the log path.
    case "rolledBack":
      return t("forkUpdates.card.rolledBack");
    case "downloadFailed":
      if (card.failure.kind === "tooLarge") {
        return t("forkUpdates.downloadTooLarge", { size: card.failure.maxFileMb });
      }
      return card.failure.kind === "noSpace"
        ? t("forkUpdates.downloadNoSpace")
        : t("forkUpdates.card.downloadFailed");
    case "macDownloadFailed":
      return describeForkUpdateFailure(card.message).offline
        ? t("forkUpdates.card.installFailedOffline")
        : t("forkUpdates.card.macDownloadFailed");
    case "installFailed":
      return describeForkUpdateFailure(card.message).offline
        ? t("forkUpdates.card.installFailedOffline")
        : t("forkUpdates.card.installFailed");
    case "downloading":
    case "waitingWifi":
    case "waitingTap":
    case "iosAvailable":
    case "macDownloading":
    case "macWaitingCharger":
      return summary;
  }
}

function cardAction(
  action: ForkUpdateCardAction,
  index: number,
  openBariStore: () => void,
  t: TFunction,
): SidebarCalloutAction {
  // The last button is the one that moves the update forward.
  const variant = index === 0 ? "secondary" : "primary";
  switch (action) {
    case "whatsNew":
      return {
        label: t("forkUpdates.actions.whatsNew"),
        onPress: openForkWhatsNew,
        variant,
        testID: "fork-update-whats-new",
      };
    case "update":
      return {
        label: t("forkUpdates.actions.install"),
        onPress: () => void startForkUpdate(),
        variant,
        testID: "fork-update-install",
      };
    case "cancel":
      return {
        label: t("forkUpdates.actions.cancel"),
        onPress: () => void cancelForkDownload(),
        variant,
        testID: "fork-update-cancel",
      };
    case "restart":
      return {
        label: t("forkUpdates.actions.restart"),
        onPress: () => void startForkUpdate(),
        variant,
        testID: "fork-update-restart",
      };
    case "downloadNow":
      return {
        label: t("forkUpdates.actions.downloadNow"),
        onPress: () => void syncPhoneDownload({ asked: true }),
        variant,
        testID: "fork-update-download-now",
      };
    case "retry":
      return {
        label: t("forkUpdates.actions.retry"),
        onPress: () => void retryForkDownload(),
        variant,
        testID: "fork-update-retry",
      };
    case "openBariStore":
      return {
        label: t("forkUpdates.actions.openBariStore"),
        onPress: openBariStore,
        variant,
        testID: "fork-update-open-baristore",
      };
  }
}

const styles = StyleSheet.create((theme) => ({
  toastText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  noteRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  description: {
    gap: theme.spacing[1],
  },
  logPath: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
  },
}));
