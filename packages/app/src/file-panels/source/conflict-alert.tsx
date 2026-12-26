import { useCallback, useMemo, useState, type ReactNode } from "react";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { DiffViewer } from "@/components/diff-viewer";
import { Button } from "@/components/ui/button";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { buildLineDiff } from "@/utils/tool-call-parsers";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";

const ThemedAlertTriangle = withUnistyles(AlertTriangle);
const warningIconMapping = (theme: Theme) => ({ color: theme.colors.palette.amber[500] });

interface FileChangedAlertState {
  kind: "changed";
  canOverwrite: boolean;
  /** The text in the editor. */
  mine: string;
  /** The text `onOverwrite` replaces. Null until it was read. */
  disk: string | null;
  onReload(): void;
  onOverwrite(): void;
}

export type FileConflictAlertState =
  | FileChangedAlertState
  | { kind: "deleted"; onSaveAgain(): void };

export function FileConflictAlert({ state }: { state: FileConflictAlertState }) {
  const { t } = useTranslation();
  if (state.kind === "deleted") {
    return (
      <ConflictAlertFrame
        title={t("panels.file.editor.deletedTitle")}
        description={t("panels.file.editor.preservedDescription")}
      >
        <Button variant="outline" onPress={state.onSaveAgain} testID="file-conflict-save-again">
          {t("panels.file.editor.saveAgain")}
        </Button>
      </ConflictAlertFrame>
    );
  }
  return <FileChangedAlert state={state} />;
}

function FileChangedAlert({ state }: { state: FileChangedAlertState }) {
  const { t } = useTranslation();
  const [comparing, setComparing] = useState(false);
  const { canOverwrite, disk, onOverwrite, onReload } = state;
  const handleCompare = useCallback(() => setComparing(true), []);
  const handleCloseCompare = useCallback(() => setComparing(false), []);
  const choices = (
    <>
      {canOverwrite ? (
        <Button variant="outline" onPress={onOverwrite} testID="file-conflict-keep-mine">
          {t("panels.file.editor.overwrite")}
        </Button>
      ) : null}
      <Button variant="outline" onPress={onReload} testID="file-conflict-use-theirs">
        {t("panels.file.editor.reload")}
      </Button>
    </>
  );
  return (
    <ConflictAlertFrame
      title={t("panels.file.editor.changedOnDisk")}
      description={canOverwrite ? t("panels.file.editor.conflictDescription") : undefined}
    >
      {canOverwrite && disk !== null ? (
        <Button variant="secondary" onPress={handleCompare} testID="file-conflict-compare">
          {t("panels.file.editor.compare")}
        </Button>
      ) : null}
      {choices}
      {comparing && disk !== null ? (
        <ConflictComparison mine={state.mine} disk={disk} onClose={handleCloseCompare}>
          {choices}
        </ConflictComparison>
      ) : null}
    </ConflictAlertFrame>
  );
}

/** His text against the text on disk, with the same two choices under it. */
function ConflictComparison({
  mine,
  disk,
  children,
  onClose,
}: {
  mine: string;
  disk: string;
  /** The choices. */
  children: ReactNode;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lines = useMemo(() => buildLineDiff(mine, disk), [disk, mine]);
  const footer = useMemo(() => <View style={styles.sheetActions}>{children}</View>, [children]);
  const header = useMemo(
    () => ({
      title: t("panels.file.editor.compareTitle"),
      subtitle: <Text style={styles.description}>{t("panels.file.editor.compareLegend")}</Text>,
    }),
    [t],
  );
  return (
    <AdaptiveModalSheet
      visible
      header={header}
      onClose={onClose}
      snapPoints={COMPARISON_SNAP_POINTS}
      testID="file-conflict-comparison"
      footer={footer}
    >
      <DiffViewer diffLines={lines} />
    </AdaptiveModalSheet>
  );
}

function ConflictAlertFrame({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.container} testID="file-conflict-alert" accessibilityRole="alert">
      <ThemedAlertTriangle size={ICON_SIZE.sm} uniProps={warningIconMapping} />
      <View style={styles.message}>
        <Text style={styles.title}>{title}</Text>
        {description ? <Text style={styles.description}>{description}</Text> : null}
      </View>
      <View style={styles.actions}>{children}</View>
    </View>
  );
}

const COMPARISON_SNAP_POINTS = ["90%"];

const styles = StyleSheet.create((theme) => ({
  container: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.palette.amber[500],
    backgroundColor: theme.colors.surface1,
  },
  message: {
    flex: 1,
    flexBasis: 180,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  title: {
    color: theme.colors.palette.amber[500],
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
  },
  description: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    maxWidth: "100%",
    marginLeft: "auto",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  sheetActions: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
}));
