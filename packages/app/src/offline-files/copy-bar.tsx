import { useCallback } from "react";
import { Text, View } from "react-native";
import Download from "lucide-react-native/icons/download";
import ExternalLink from "lucide-react-native/icons/external-link";
import PackageOpen from "lucide-react-native/icons/package-open";
import Share2 from "lucide-react-native/icons/share-2";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { canInstallPackage, installSavedPackage } from "@/downloads/install-package";
import { canOpenWith, openSavedFileWith } from "@/downloads/open-with";
import { shareSavedFile } from "@/downloads/share-saved-file";
import { toErrorMessage } from "@/utils/error-messages";
import { formatTimeAgo } from "@/utils/time";
import type { OfflineFile } from "./store";
import { useDownloadSaved } from "./use-download-saved";

/**
 * Says the file is a saved copy and how old it is, and hands it to other apps. An APK on an
 * Android build that may install packages also gets Install.
 */
export function OfflineCopyBar({
  entry,
  actions = true,
}: {
  entry: OfflineFile;
  /** False when the page under the bar offers them itself. */
  actions?: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const fileName = entry.path.split(/[\\/]/).pop() ?? "file";
  const share = useCallback(async () => {
    try {
      await shareSavedFile(entry);
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }, [entry, toast]);
  const openWith = useCallback(async () => {
    try {
      await openSavedFileWith(entry);
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }, [entry, toast]);
  const download = useDownloadSaved(entry);
  const install = useCallback(async () => {
    try {
      await installSavedPackage(entry);
    } catch {
      toast.error(t("downloads.installFailed"));
    }
  }, [entry, t, toast]);
  return (
    <View style={styles.offlineBar} testID="offline-file-bar">
      <Text style={styles.offlineText} numberOfLines={1}>
        {t("offlineFiles.savedAgo", { time: formatTimeAgo(new Date(entry.savedAt)) })}
      </Text>
      {actions ? (
        <View style={styles.actions}>
          {canOpenWith ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={ExternalLink}
              onPress={openWith}
              testID="offline-file-open-with"
            >
              {t("downloads.openWith")}
            </Button>
          ) : null}
          {canInstallPackage(fileName) ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={PackageOpen}
              onPress={install}
              testID="offline-file-install"
            >
              {t("downloads.install")}
            </Button>
          ) : null}
          {canOpenWith ? (
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Download}
              onPress={download}
              accessibilityLabel={t("workspace.fileActions.download")}
              testID="offline-file-download"
            />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            leftIcon={Share2}
            onPress={share}
            accessibilityLabel={t("offlineFiles.share")}
            testID="offline-file-share"
          >
            {canOpenWith ? null : t("offlineFiles.share")}
          </Button>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  offlineBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  offlineText: {
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
  },
}));
