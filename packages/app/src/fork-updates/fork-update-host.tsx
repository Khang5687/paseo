import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useMemo } from "react";
import { AppState, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarCalloutDescriptionText,
  type SidebarCalloutAction,
} from "@/components/sidebar-callout";
import { useSidebarCallouts } from "@/contexts/sidebar-callout-context";
import { useToast } from "@/contexts/toast-context";
import { useSessionStore } from "@/stores/session-store";
import {
  describeForkUpdateCard,
  describeForkUpdateFailure,
  formatForkBuildLabel,
  forkUpdateCardDismissalKey,
  FORK_UPDATE_CALLOUT_ID,
  type ForkUpdateCard,
  type ForkUpdateCardAction,
} from "./model";
import {
  loadOwnForkBuild,
  openForkWhatsNew,
  refreshForkUpdates,
  retryForkDownload,
  startForkUpdate,
  syncPhoneDownload,
  useForkUpdatesStore,
} from "./store";
import { ForkWhatsNewSheet } from "./whats-new-sheet";

// Fork-only (Khang5687/paseo): asks the build host about new fork builds and shows the sidebar
// Update card. See docs/fork-updates.md.

const REFRESH_MS = 10 * 60_000;
const LAST_BUILD_KEY = "fork-updates:last-build";
// Above the store app's update card (200): a fork build never gets that one anyway.
const CALLOUT_PRIORITY = 300;

/** Build summary for the card: "Build Nov 30 · 08:56 · 15 changes". */
export function useForkBuildSummary(): string | null {
  const { t } = useTranslation();
  const status = useForkUpdatesStore((state) => state.source?.status ?? null);
  if (!status?.newest) return null;
  return t("forkUpdates.summary", {
    build: formatForkBuildLabel(status.newest.builtAt),
    changes: t("forkUpdates.changes", { count: status.changes.length }),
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
    if (!own || !feedHosts) return;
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
  useForkUpdateCallout();

  return own ? <ForkWhatsNewSheet /> : null;
}

/** "Updated to build Nov 30 · 08:56" once, the first time a new build opens. */
function useUpdatedToast() {
  const { t } = useTranslation();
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
      toast.show(
        <Text style={styles.toastText}>
          {t("forkUpdates.updatedToast", { build: formatForkBuildLabel(build.builtAt) })}
        </Text>,
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [build, t, toast]);
}

function useForkUpdateCallout() {
  const { t } = useTranslation();
  const callouts = useSidebarCallouts();
  const own = useForkUpdatesStore((state) => state.own);
  const updateAvailable = useForkUpdatesStore(
    (state) => state.source?.status.updateAvailable ?? false,
  );
  const download = useForkUpdatesStore((state) => state.download);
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
    const failed = card.kind === "installFailed" || card.kind === "macDownloadFailed";
    const logPath = failed ? card.logPath : undefined;
    const reason = failed ? describeForkUpdateFailure(card.message).reason : null;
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
      description: failed ? (
        <View style={styles.description}>
          <SidebarCalloutDescriptionText>{line}</SidebarCalloutDescriptionText>
          {reason ? (
            <Text style={styles.logPath} selectable testID="fork-update-failure-reason">
              {reason}
            </Text>
          ) : null}
          {logPath ? (
            <Text style={styles.logPath} selectable testID="fork-update-log-path">
              {t("forkUpdates.card.logPath", { path: logPath })}
            </Text>
          ) : null}
        </View>
      ) : (
        line
      ),
      actions: card.actions.map((action, index) => cardAction(action, index, t)),
      testID: "fork-update-callout",
    });
  }, [callouts, card, github, newestBuildId, summary, t]);
}

function cardTitle(card: ForkUpdateCard, github: boolean, t: TFunction): string {
  switch (card.kind) {
    case "phoneReady":
    case "macReady":
      return t("forkUpdates.card.readyTitle");
    case "waitingWifi":
      return t("forkUpdates.card.waitingWifiTitle");
    case "waitingTap":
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
    case "downloading":
      return t("forkUpdates.card.downloading", { summary, percent: card.percent });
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
    case "waitingWifi":
    case "waitingTap":
    case "macDownloading":
    case "macWaitingCharger":
      return summary;
  }
}

function cardAction(
  action: ForkUpdateCardAction,
  index: number,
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
        label: t("forkUpdates.actions.update"),
        onPress: () => void startForkUpdate(),
        variant,
        testID: "fork-update-install",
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
  }
}

const styles = StyleSheet.create((theme) => ({
  toastText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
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
