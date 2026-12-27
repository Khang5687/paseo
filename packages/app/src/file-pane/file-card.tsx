import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import Download from "lucide-react-native/icons/download";
import ExternalLink from "lucide-react-native/icons/external-link";
import PackageOpen from "lucide-react-native/icons/package-open";
import Share2 from "lucide-react-native/icons/share-2";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { MaterialFileIcon } from "@/components/material-file-icon";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { canInstallPackage, installSavedPackage } from "@/downloads/install-package";
import { canOpenWith, openSavedFileWith } from "@/downloads/open-with";
import { shareSavedFile } from "@/downloads/share-saved-file";
import type { OfflineFile } from "@/offline-files/store";
import { SendToButton } from "@/send-to/send-to-button";
import { toErrorMessage } from "@/utils/error-messages";
import { formatFileSize } from "@/utils/format-file-size";

const ICON = 56;

/**
 * The page of a file Paseo cannot show: what it is, then what to do with it, the likeliest first.
 * On Android that is the app that opens it (the installer for an APK), then Download, with Share
 * and Send to small under them. Elsewhere it is Download and Send to.
 */
export function FileCard({
  serverId,
  path,
  fileName,
  size,
  oversized = false,
  getFile,
  onDownload,
}: {
  serverId: string;
  /** Absolute, on the host. */
  path: string;
  fileName: string;
  size: number;
  /** Paseo shows this kind of file, but not one this big. */
  oversized?: boolean;
  /** This device's copy; copies the file from the host first when there is none. */
  getFile: () => Promise<OfflineFile>;
  /** Left out where the page has nowhere to put a download. */
  onDownload?: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (action: (file: OfflineFile) => Promise<void>) => {
      setBusy(true);
      try {
        await action(await getFile());
      } catch (error) {
        toast.error(toErrorMessage(error));
      } finally {
        setBusy(false);
      }
    },
    [getFile, toast],
  );
  const installs = canInstallPackage(fileName);
  const open = useCallback(
    () => run(installs ? installSavedPackage : openSavedFileWith),
    [installs, run],
  );
  const share = useCallback(() => run(shareSavedFile), [run]);
  return (
    <View style={styles.card} testID="file-card">
      <MaterialFileIcon fileName={fileName} size={ICON} />
      <View style={styles.about}>
        <Text style={styles.name} numberOfLines={3} selectable>
          {fileName}
        </Text>
        <Text style={styles.muted}>{formatFileSize(size)}</Text>
        <Text style={styles.muted}>
          {oversized
            ? t("panels.file.tooLargeToDisplay")
            : t("panels.file.binaryPreviewUnavailable")}
        </Text>
      </View>
      <View style={styles.actions}>
        {canOpenWith ? (
          <Button
            variant="default"
            leftIcon={installs ? PackageOpen : ExternalLink}
            loading={busy}
            onPress={open}
            testID={installs ? "file-install" : "file-open-with"}
          >
            {t(installs ? "downloads.install" : "downloads.openWith")}
          </Button>
        ) : null}
        {onDownload ? (
          <Button variant="outline" leftIcon={Download} onPress={onDownload} testID="file-download">
            {t("workspace.fileActions.download")}
          </Button>
        ) : null}
        {canOpenWith ? (
          <View style={styles.small}>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={Share2}
              disabled={busy}
              onPress={share}
              testID="file-share"
            >
              {t("offlineFiles.share")}
            </Button>
            <SendToButton serverId={serverId} absolutePath={path} quiet />
          </View>
        ) : (
          <SendToButton serverId={serverId} absolutePath={path} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { width: "100%", maxWidth: 320, alignItems: "center", gap: theme.spacing[6] },
  about: { alignItems: "center", gap: theme.spacing[1] },
  name: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.medium,
    textAlign: "center",
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  actions: { alignSelf: "stretch", gap: theme.spacing[2] },
  small: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
}));
