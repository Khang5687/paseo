import { useCallback, useState } from "react";
import { View } from "react-native";
import Download from "lucide-react-native/icons/download";
import ExternalLink from "lucide-react-native/icons/external-link";
import Share2 from "lucide-react-native/icons/share-2";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import type { OfflineFile } from "@/offline-files/store";
import { toErrorMessage } from "@/utils/error-messages";
import { canInstallPackage, installSavedPackage } from "./install-package";
import { canOpenWith, openSavedFileWith } from "./open-with";
import { shareSavedFile } from "./share-saved-file";

/**
 * What an Android phone can do with a file Paseo cannot show: open it with an app the owner
 * picks, an APK goes to the installer, and Share is the smaller second choice. Renders nothing
 * where there is no list of apps to pick from.
 */
export function FileHandOff({
  fileName,
  getFile,
}: {
  fileName: string;
  /** This device's copy; copies the file from the host first when there is none. */
  getFile: () => Promise<OfflineFile>;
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
  const open = useCallback(() => run(openSavedFileWith), [run]);
  const install = useCallback(() => run(installSavedPackage), [run]);
  const share = useCallback(() => run(shareSavedFile), [run]);
  if (!canOpenWith) return null;
  return (
    <View style={styles.actions}>
      {canInstallPackage(fileName) ? (
        <Button
          variant="default"
          leftIcon={Download}
          loading={busy}
          onPress={install}
          testID="file-install"
        >
          {t("downloads.install")}
        </Button>
      ) : (
        <Button
          variant="default"
          leftIcon={ExternalLink}
          loading={busy}
          onPress={open}
          testID="file-open-with"
        >
          {t("downloads.openWith")}
        </Button>
      )}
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
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { alignItems: "center", gap: theme.spacing[2] },
}));
