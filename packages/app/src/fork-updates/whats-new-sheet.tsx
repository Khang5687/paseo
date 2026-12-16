import { useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { StatusBadge } from "@/components/ui/status-badge";
import { describeForkBuilds, formatForkBuildLabel, formatForkChange } from "./model";
import { closeForkWhatsNew, useForkUpdatesStore } from "./store";

const SNAP_POINTS = ["70%", "95%"];

/** Every fork build the feed keeps, newest first, with the PRs each one merged. */
export function ForkWhatsNewSheet() {
  const { t } = useTranslation();
  const visible = useForkUpdatesStore((state) => state.whatsNewOpen);
  const status = useForkUpdatesStore((state) => state.source?.status ?? null);
  const ownSha = useForkUpdatesStore((state) => state.own?.build.sha ?? "");
  const builds = useMemo(
    () => (status ? describeForkBuilds(status, ownSha) : []),
    [ownSha, status],
  );
  const header: SheetHeader = useMemo(() => ({ title: t("forkUpdates.whatsNew.title") }), [t]);

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={closeForkWhatsNew}
      snapPoints={SNAP_POINTS}
      desktopMaxWidth={560}
      testID="fork-whats-new-sheet"
    >
      <View style={styles.list}>
        {builds.length === 0 ? (
          <Text style={styles.muted}>{t("forkUpdates.whatsNew.empty")}</Text>
        ) : null}
        {builds.map((build) => (
          <View key={build.id} style={styles.build} testID={`fork-whats-new-${build.id}`}>
            <View style={styles.heading}>
              <Text style={styles.label}>{formatForkBuildLabel(build.builtAt)}</Text>
              {build.isNew ? (
                <StatusBadge label={t("forkUpdates.whatsNew.newBadge")} variant="success" />
              ) : null}
              {build.isYours ? <StatusBadge label={t("forkUpdates.whatsNew.yoursBadge")} /> : null}
            </View>
            {build.changes.length === 0 ? (
              <Text style={styles.muted}>{t("forkUpdates.whatsNew.noChanges")}</Text>
            ) : (
              build.changes.map((change) => (
                <Text key={`${change.pr ?? "x"}:${change.title}`} style={styles.change}>
                  {formatForkChange(change)}
                </Text>
              ))
            )}
          </View>
        ))}
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: theme.spacing[6],
    paddingBottom: theme.spacing[4],
  },
  build: {
    gap: theme.spacing[2],
  },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingBottom: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  label: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  change: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  muted: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
