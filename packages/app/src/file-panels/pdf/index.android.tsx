import { useCallback, useState } from "react";
import { File as FSFile } from "expo-file-system";
import ExternalLink from "lucide-react-native/icons/external-link";
import { Text, View, type NativeSyntheticEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-context";
import { resolveDownloadTargetFile } from "@/downloads/cache-file";
import { openWith } from "@/downloads/open-with";
import { toErrorMessage } from "@/utils/error-messages";
import { PdfView } from "../../../modules/paseo-files";
import { FilePanelLoading } from "../loading";

const fill = { flex: 1 };

/** The pages under each other in the app's own view, with "3 / 100" in the corner. */
export function PdfPages({ url, fileName }: { url: string; fileName: string }) {
  const { t } = useTranslation();
  const [place, setPlace] = useState<{ page: number; count: number } | null>(null);
  const [failed, setFailed] = useState<"locked" | "broken" | null>(null);
  const handlePage = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<{ page: number; count: number }>) =>
      setPlace({ page: nativeEvent.page, count: nativeEvent.count }),
    [],
  );
  const handleFailed = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<{ locked: boolean }>) =>
      setFailed(nativeEvent.locked ? "locked" : "broken"),
    [],
  );
  const toast = useToast();
  // The other app gets a copy under the file's own name; `url` may carry an id.
  const openInApp = useCallback(async () => {
    try {
      const copy = resolveDownloadTargetFile(fileName);
      await new FSFile(url).copy(copy);
      await openWith({ uri: copy.contentUri, mimeType: "application/pdf" });
    } catch (error) {
      toast.error(toErrorMessage(error));
    }
  }, [fileName, toast, url]);
  if (!PdfView || failed) {
    return (
      <View style={styles.centerState}>
        <Text style={styles.failedText}>
          {t(failed === "locked" ? "panels.file.pdfLocked" : "panels.file.pdfBroken")}
        </Text>
        <Button
          variant="default"
          leftIcon={ExternalLink}
          onPress={openInApp}
          testID="pdf-open-with"
        >
          {t("downloads.openWith")}
        </Button>
      </View>
    );
  }
  return (
    <View style={fill}>
      <PdfView
        key={url}
        uri={url}
        style={fill}
        onPage={handlePage}
        onFailed={handleFailed}
        testID="pdf-file-preview"
      />
      {place ? (
        <View style={styles.place} pointerEvents="none">
          <Text style={styles.placeText} testID="pdf-page">
            {`${place.page} / ${place.count}`}
          </Text>
        </View>
      ) : (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <FilePanelLoading />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[4],
  },
  failedText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  place: {
    position: "absolute",
    right: theme.spacing[3],
    bottom: theme.spacing[3],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  placeText: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));
