import { useCallback, useState } from "react";
import { Text, View, type NativeSyntheticEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PdfView } from "../../../modules/paseo-files";
import { FilePanelLoading } from "../loading";

const fill = { flex: 1 };

/** The pages under each other in the app's own view, with "3 / 100" in the corner. */
export function PdfPages({ url }: { url: string }) {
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
  if (!PdfView || failed) {
    return (
      <View style={styles.centerState}>
        <Text style={styles.failedText}>
          {t(failed === "locked" ? "panels.file.pdfLocked" : "panels.file.pdfBroken")}
        </Text>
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
