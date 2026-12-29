import { useCallback, useEffect } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import { StyleSheet } from "react-native-unistyles";
import { SettingsDetailRow, SettingsRow, SettingsSwitch } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useAppSettings } from "@/hooks/use-settings";
import { settingsStyles } from "@/styles/settings";
import {
  formatForkBuildLabel,
  type ForkUpdateDownload,
  type ForkUpdateInstall,
  type ForkUpdatePlatform,
  type ForkUpdatePrefetch,
} from "./model";
import {
  applyForkAutoDownload,
  openForkWhatsNew,
  refreshForkUpdates,
  startForkUpdate,
  syncPhoneDownload,
  useForkUpdatesStore,
} from "./store";
import { useOpenBariStore } from "./use-open-baristore";

const startUpdate = () => void startForkUpdate();
const downloadNow = () => void syncPhoneDownload({ asked: true });

// Fork-only (Khang5687/paseo): the fork build rows in Settings › About (docs/fork-updates.md).
// They show only in a fork build that knows which build it is.
export function ForkUpdateAboutRows() {
  const { t } = useTranslation();
  const own = useForkUpdatesStore((state) => state.own);
  const status = useForkUpdatesStore((state) => state.source?.status ?? null);
  const partialChanges = useForkUpdatesStore((state) => state.source?.partialChanges ?? false);
  const download = useForkUpdatesStore((state) => state.download);
  const install = useForkUpdatesStore((state) => state.install);
  const prefetch = useForkUpdatesStore((state) => state.prefetch);
  const github = useForkUpdatesStore((state) => state.source?.serverId === null);
  // Opening About asks for the newest build again: the rows otherwise wait for the 10-minute refresh
  // and can offer a build the feed already replaced.
  useEffect(() => {
    if (own) void refreshForkUpdates();
  }, [own]);
  if (!own) return null;

  return (
    <>
      <View style={settingsStyles.rowBorder}>
        <SettingsRow
          label={t("forkUpdates.about.thisDevice")}
          hint={t("forkUpdates.about.thisDeviceHint")}
          testID="fork-about-this-device"
        >
          <Text style={styles.value}>
            {formatForkBuildLabel(own.build.builtAt) || own.build.sha.slice(0, 9)}
          </Text>
        </SettingsRow>
      </View>
      {status?.newest ? (
        <>
          <View style={settingsStyles.rowBorder}>
            <SettingsRow
              label={t("forkUpdates.about.newest")}
              hint={newestHint(t, status, partialChanges)}
              testID="fork-about-newest"
            >
              <Text style={styles.value}>{formatForkBuildLabel(status.newest.builtAt)}</Text>
            </SettingsRow>
          </View>
          <View style={settingsStyles.rowBorder}>
            <SettingsRow
              label={t("forkUpdates.about.update")}
              hint={updateHint(
                t,
                own.platform,
                status.updateAvailable,
                download,
                install,
                prefetch,
                github,
              )}
              testID="fork-about-update"
            >
              <UpdateButton
                platform={own.platform}
                updateAvailable={status.updateAvailable}
                download={download}
                install={install}
              />
            </SettingsRow>
          </View>
          <View style={settingsStyles.rowBorder}>
            <SettingsDetailRow
              label={t("forkUpdates.about.whatsNew")}
              hint={t("forkUpdates.about.whatsNewHint")}
              onPress={openForkWhatsNew}
              testID="fork-about-whats-new"
            />
          </View>
        </>
      ) : null}
      {/* BariStore downloads the update there. */}
      {own.platform === "ios" ? null : <AutoDownloadRow platform={own.platform} />}
    </>
  );
}

function newestHint(t: TFunction, status: ForkUpdatesStatus, partialChanges: boolean): string {
  if (!status.updateAvailable) return t("forkUpdates.about.newestCurrent");
  return partialChanges
    ? t("forkUpdates.about.newestHintNoCount")
    : t("forkUpdates.about.newestHint", { count: status.changes.length });
}

/** "Download updates automatically": off, nothing downloads until a tap (docs/fork-updates.md). */
function AutoDownloadRow({ platform }: { platform: ForkUpdatePlatform }) {
  const { t } = useTranslation();
  const { settings, isLoading, updateSettings } = useAppSettings();
  const change = useCallback(
    (forkUpdatesAutoDownload: boolean) =>
      void updateSettings({ forkUpdatesAutoDownload }).then(applyForkAutoDownload),
    [updateSettings],
  );
  return (
    <View style={settingsStyles.rowBorder}>
      <SettingsSwitch
        label={t("forkUpdates.about.autoDownload")}
        hint={autoDownloadHint(t, platform, !isLoading && settings.forkUpdatesAutoDownload)}
        value={isLoading ? null : settings.forkUpdatesAutoDownload}
        onValueChange={change}
        testID="fork-about-auto-download"
      />
    </View>
  );
}

/** The hint says what the switch does in its current position. */
function autoDownloadHint(t: TFunction, platform: ForkUpdatePlatform, on: boolean): string {
  if (platform === "mac") {
    return on
      ? t("forkUpdates.about.autoDownloadHintMacOn")
      : t("forkUpdates.about.autoDownloadHintMac");
  }
  return on ? t("forkUpdates.about.autoDownloadHintOn") : t("forkUpdates.about.autoDownloadHint");
}

function updateHint(
  t: TFunction,
  platform: ForkUpdatePlatform,
  updateAvailable: boolean,
  download: ForkUpdateDownload,
  install: ForkUpdateInstall,
  prefetch: ForkUpdatePrefetch,
  github: boolean,
): string {
  if (!updateAvailable) return t("forkUpdates.about.updateCurrent");
  if (platform === "ios") return t("forkUpdates.about.updateInBariStore");
  if (platform === "mac") {
    if (install.kind === "running") {
      return github
        ? t("forkUpdates.card.installingGithubTitle")
        : t("forkUpdates.card.installingTitle");
    }
    if (install.kind === "rolledBack") return t("forkUpdates.about.updateRolledBack");
    if (install.kind === "failed") return install.message;
    // Restart stays on here while it downloads: it waits for the download, then installs.
    if (prefetch.kind === "downloading") return t("forkUpdates.card.macDownloadingTitle");
    if (prefetch.kind === "waitingCharger") return t("forkUpdates.card.macWaitingChargerTitle");
    if (prefetch.kind === "failed") return prefetch.message;
    if (prefetch.kind === "ready") return t("forkUpdates.about.updateReady");
    return t("forkUpdates.about.updateAvailable");
  }
  switch (download.kind) {
    case "ready":
      return t("forkUpdates.about.updateReady");
    case "waitingWifi":
      return t("forkUpdates.about.updateWaitingWifi");
    case "waitingTap":
      return t("forkUpdates.about.updateWaitingTap");
    case "downloading":
      return t("forkUpdates.about.updateDownloading", { percent: download.percent });
    case "failed":
      if (download.failure.kind === "tooLarge") {
        return t("forkUpdates.downloadTooLarge", { size: download.failure.maxFileMb });
      }
      return download.failure.kind === "noSpace"
        ? t("forkUpdates.downloadNoSpace")
        : t("forkUpdates.about.updateDownloadFailed");
    case "none":
      return t("forkUpdates.about.updateAvailable");
  }
}

function UpdateButton(props: {
  platform: ForkUpdatePlatform;
  updateAvailable: boolean;
  download: ForkUpdateDownload;
  install: ForkUpdateInstall;
}) {
  const { t } = useTranslation();
  if (!props.updateAvailable) {
    return <Text style={styles.value}>{t("forkUpdates.about.upToDate")}</Text>;
  }
  if (props.platform === "ios") return <OpenBariStoreButton />;
  if (props.platform === "mac") {
    return (
      <Button
        variant="default"
        onPress={startUpdate}
        disabled={props.install.kind === "running" || props.install.kind === "rolledBack"}
        testID="fork-about-restart"
      >
        {t("forkUpdates.actions.restart")}
      </Button>
    );
  }
  const kind = props.download.kind;
  if (kind === "waitingWifi" || kind === "waitingTap" || kind === "failed") {
    return (
      <Button variant="outline" onPress={downloadNow} testID="fork-about-download-now">
        {t("forkUpdates.actions.downloadNow")}
      </Button>
    );
  }
  return (
    <Button
      variant="default"
      onPress={startUpdate}
      disabled={kind !== "ready"}
      testID="fork-about-install"
    >
      {t("forkUpdates.actions.update")}
    </Button>
  );
}

function OpenBariStoreButton() {
  const { t } = useTranslation();
  const openBariStore = useOpenBariStore();
  return (
    <Button variant="default" onPress={openBariStore} testID="fork-about-open-baristore">
      {t("forkUpdates.actions.openBariStore")}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  value: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
