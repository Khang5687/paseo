import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { SettingsSwitch } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useAppSettings } from "@/hooks/use-settings";
import { PressHighlight } from "@/components/ui/press-highlight";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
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
  startForkUpdate,
  syncPhoneDownload,
  useForkUpdatesStore,
} from "./store";

const ThemedChevron = withUnistyles(ChevronRight);
const mutedColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const startUpdate = () => void startForkUpdate();
const downloadNow = () => void syncPhoneDownload({ asked: true });

// Fork-only (Khang5687/paseo): the fork build rows in Settings › About (docs/fork-updates.md).
// They show only in a fork build that knows which build it is.
export function ForkUpdateAboutRows() {
  const { t } = useTranslation();
  const own = useForkUpdatesStore((state) => state.own);
  const status = useForkUpdatesStore((state) => state.source?.status ?? null);
  const download = useForkUpdatesStore((state) => state.download);
  const install = useForkUpdatesStore((state) => state.install);
  const prefetch = useForkUpdatesStore((state) => state.prefetch);
  const github = useForkUpdatesStore((state) => state.source?.serverId === null);
  if (!own) return null;

  return (
    <>
      <View style={[settingsStyles.row, settingsStyles.rowBorder]} testID="fork-about-this-device">
        <View style={settingsStyles.rowContent}>
          <Text style={settingsStyles.rowTitle}>{t("forkUpdates.about.thisDevice")}</Text>
          <Text style={settingsStyles.rowHint}>{t("forkUpdates.about.thisDeviceHint")}</Text>
        </View>
        <Text style={styles.value}>
          {formatForkBuildLabel(own.build.builtAt) || own.build.sha.slice(0, 9)}
        </Text>
      </View>
      {status?.newest ? (
        <>
          <View style={[settingsStyles.row, settingsStyles.rowBorder]} testID="fork-about-newest">
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("forkUpdates.about.newest")}</Text>
              <Text style={settingsStyles.rowHint}>
                {status.updateAvailable
                  ? t("forkUpdates.about.newestHint", { count: status.changes.length })
                  : t("forkUpdates.about.newestCurrent")}
              </Text>
            </View>
            <Text style={styles.value}>{formatForkBuildLabel(status.newest.builtAt)}</Text>
          </View>
          <View style={[settingsStyles.row, settingsStyles.rowBorder]} testID="fork-about-update">
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("forkUpdates.about.update")}</Text>
              <Text style={settingsStyles.rowHint}>
                {updateHint(
                  t,
                  own.platform,
                  status.updateAvailable,
                  download,
                  install,
                  prefetch,
                  github,
                )}
              </Text>
            </View>
            <UpdateButton
              platform={own.platform}
              updateAvailable={status.updateAvailable}
              download={download}
              install={install}
            />
          </View>
          <PressHighlight
            style={[settingsStyles.row, settingsStyles.rowBorder]}
            highlightStyle={styles.rowPressed}
            onPress={openForkWhatsNew}
            accessibilityRole="button"
            testID="fork-about-whats-new"
          >
            <View style={settingsStyles.rowContent}>
              <Text style={settingsStyles.rowTitle}>{t("forkUpdates.about.whatsNew")}</Text>
              <Text style={settingsStyles.rowHint}>{t("forkUpdates.about.whatsNewHint")}</Text>
            </View>
            <ThemedChevron size={ICON_SIZE.sm} uniProps={mutedColor} />
          </PressHighlight>
        </>
      ) : null}
      <AutoDownloadRow platform={own.platform} />
    </>
  );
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
        hint={
          platform === "mac"
            ? t("forkUpdates.about.autoDownloadHintMac")
            : t("forkUpdates.about.autoDownloadHint")
        }
        value={isLoading ? null : settings.forkUpdatesAutoDownload}
        onValueChange={change}
        testID="fork-about-auto-download"
      />
    </View>
  );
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
      return download.failure.kind === "tooLarge"
        ? t("forkUpdates.downloadTooLarge", { size: download.failure.maxFileMb })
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

const styles = StyleSheet.create((theme) => ({
  value: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface3,
  },
}));
