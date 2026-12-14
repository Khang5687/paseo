import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { SidebarCalloutDescriptionText } from "@/components/sidebar-callout";
import { Button } from "@/components/ui/button";
import { formatForkDownloadedMb } from "./model";
import { cancelForkDownload, openForkWhatsNew, useForkUpdatesStore } from "./store";

// Fork-only (Khang5687/paseo): the Update card while the phone downloads the update: a bar, how
// many MB, What's new and Cancel. See "Phone" in docs/fork-updates.md.

export function ForkUpdateCardProgress({ summary }: { summary: string }) {
  const { t } = useTranslation();
  const download = useForkUpdatesStore((state) => state.download);
  const progress = download.kind === "downloading" ? download : null;
  const percent = progress?.percent ?? 0;
  const mb = progress ? formatForkDownloadedMb(progress) : null;
  const accessibilityValue = useMemo(() => ({ min: 0, max: 100, now: percent }), [percent]);
  const fillStyle = useMemo(() => [styles.fill, { width: `${percent}%` as const }], [percent]);

  return (
    <View style={styles.container}>
      <SidebarCalloutDescriptionText>{summary}</SidebarCalloutDescriptionText>
      <View
        style={styles.track}
        accessibilityRole="progressbar"
        accessibilityLabel={t("forkUpdates.card.downloadingTitle")}
        accessibilityValue={accessibilityValue}
        testID="fork-update-progress"
      >
        <View style={fillStyle} />
      </View>
      <View style={styles.row}>
        <Text style={styles.amount} numberOfLines={1} testID="fork-update-progress-mb">
          {mb ? t("forkUpdates.card.downloadedMb", mb) : t("common.states.starting")}
        </Text>
        <Button variant="ghost" size="sm" onPress={openForkWhatsNew} testID="fork-update-whats-new">
          {t("forkUpdates.actions.whatsNew")}
        </Button>
        {progress?.cancellable ? (
          <Button variant="ghost" size="sm" onPress={cancelDownload} testID="fork-update-cancel">
            {t("forkUpdates.actions.cancel")}
          </Button>
        ) : null}
      </View>
    </View>
  );
}

function cancelDownload() {
  void cancelForkDownload();
}

const styles = StyleSheet.create((theme) => ({
  container: {
    gap: theme.spacing[2],
  },
  track: {
    height: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  amount: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
  },
}));
