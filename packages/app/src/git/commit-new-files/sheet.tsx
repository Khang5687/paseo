import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { SettingsCard } from "@/components/settings";
import { TreeChevron } from "@/components/tree-primitives";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { CONTROL_HEIGHTS } from "@/components/ui/control-geometry";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  readablePath,
  tickOf,
  togglePicked,
  type CommitChanges,
  type NewFilesFolder,
} from "./changes";
import { useNewFilesQuestion } from "./question";

/** A folder with more files than this starts closed. */
const OPEN_FOLDER_FILES = 5;
/** Rows drawn at a time, for the files of one folder and for the folders. */
const ROWS_PER_PAGE = 50;

/** Asks which new files a commit takes. Mount once at the app root. */
export function CommitNewFilesSheet() {
  const question = useNewFilesQuestion();
  if (!question) return null;
  return (
    <CommitNewFilesForm key={question.id} changes={question.changes} onAnswer={question.answer} />
  );
}

function CommitNewFilesForm({
  changes,
  onAnswer,
}: {
  changes: CommitChanges;
  onAnswer: (newFiles: string[] | null) => void;
}) {
  const { t } = useTranslation();
  const { changedFileCount, newFolders, hostPicksFiles, newFilesNamed } = changes;
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [shownFolders, setShownFolders] = useState(ROWS_PER_PAGE);
  const pickable = useMemo(() => newFolders.flatMap((folder) => folder.files), [newFolders]);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("workspace.git.actions.commit.label") }),
    [t],
  );

  const toggle = useCallback(
    (files: readonly string[]) => setPicked((current) => togglePicked(current, files)),
    [],
  );
  const toggleAll = useCallback(() => toggle(pickable), [pickable, toggle]);
  const showMoreFolders = useCallback(() => setShownFolders((shown) => shown + ROWS_PER_PAGE), []);
  const cancel = useCallback(() => onAnswer(null), [onAnswer]);
  const commit = useCallback(() => onAnswer([...picked]), [onAnswer, picked]);

  const actionStyle = useIsCompactFormFactor() ? styles.actionCompact : styles.action;
  const count = changedFileCount + picked.size;
  const footer = useMemo(
    () => (
      <View style={styles.actions}>
        <Button
          variant="secondary"
          style={actionStyle}
          onPress={cancel}
          testID="commit-new-files-cancel"
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          variant="default"
          style={actionStyle}
          disabled={hostPicksFiles && count === 0}
          onPress={commit}
          testID="commit-new-files-commit"
        >
          {hostPicksFiles
            ? t("workspace.git.commitNewFiles.commit", { count })
            : t("workspace.git.commitNewFiles.commitAll")}
        </Button>
      </View>
    ),
    [actionStyle, cancel, commit, count, hostPicksFiles, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={cancel}
      footer={footer}
      testID="commit-new-files"
    >
      <View style={styles.intro}>
        {changedFileCount > 0 ? (
          <Text style={styles.name} testID="commit-new-files-changed">
            {t("workspace.git.commitNewFiles.changed", { count: changedFileCount })}
          </Text>
        ) : null}
        <Text style={styles.muted}>{t(introKey(changes))}</Text>
      </View>
      {newFolders.length > 0 ? (
        <SettingsCard>
          {hostPicksFiles && pickable.length > 1 ? (
            <CheckboxRow
              checked={tickOf(pickable, picked)}
              onToggle={toggleAll}
              accessibilityLabel={t("workspace.git.commitNewFiles.tickAll")}
              style={styles.row}
              testID="commit-new-files-all"
            >
              <Text style={styles.name}>{t("workspace.git.commitNewFiles.tickAll")}</Text>
              <Text style={styles.muted}>{pickable.length}</Text>
            </CheckboxRow>
          ) : null}
          {newFolders.slice(0, shownFolders).map((folder) => (
            <FolderRows
              key={folder.path}
              folder={folder}
              picked={hostPicksFiles ? picked : null}
              onToggle={toggle}
            />
          ))}
          {newFolders.length > shownFolders ? (
            <ShowMoreRow
              more={newFolders.length - shownFolders}
              onPress={showMoreFolders}
              testID="commit-new-files-more-folders"
            />
          ) : null}
        </SettingsCard>
      ) : null}
      {newFilesNamed ? null : (
        <Text style={styles.muted}>{t("workspace.git.commitNewFiles.notNamed")}</Text>
      )}
    </AdaptiveModalSheet>
  );
}

function introKey({ hostPicksFiles }: CommitChanges) {
  return hostPicksFiles
    ? "workspace.git.commitNewFiles.pick"
    : "workspace.git.commitNewFiles.updateHost";
}

interface RowsProps {
  /** Null on a host that takes every new file: the names show without a tick. */
  picked: ReadonlySet<string> | null;
  onToggle: (files: readonly string[]) => void;
}

function FolderRows({ folder, picked, onToggle }: RowsProps & { folder: NewFilesFolder }) {
  const { t } = useTranslation();
  const { path, files, fileCount } = folder;
  const [open, setOpen] = useState(files.length <= OPEN_FOLDER_FILES);
  const [shown, setShown] = useState(ROWS_PER_PAGE);
  const toggleOpen = useCallback(() => setOpen((value) => !value), []);
  const showMore = useCallback(() => setShown((value) => value + ROWS_PER_PAGE), []);

  if (files.length === 1) {
    return <TickRow label={files[0]} files={files} picked={picked} onToggle={onToggle} />;
  }

  const name = path ? readablePath(`${path}/`) : t("workspace.git.commitNewFiles.topFolder");
  if (files.length === 0) {
    return (
      <View style={styles.row} testID={`commit-new-files-folder-${path}`}>
        <View style={styles.labels}>
          <Text style={styles.folderName}>{name}</Text>
          <Text style={styles.muted}>{t("workspace.git.commitNewFiles.tooMany")}</Text>
        </View>
        <Text style={styles.muted}>{fileCount}</Text>
      </View>
    );
  }

  return (
    <View>
      <View style={styles.folder}>
        <TickRow
          label={name}
          files={files}
          picked={picked}
          onToggle={onToggle}
          testID={`commit-new-files-folder-${path}`}
        />
        <PressHighlight
          style={styles.expand}
          onPress={toggleOpen}
          accessibilityRole="button"
          accessibilityLabel={t(
            open ? "workspace.git.commitNewFiles.hide" : "workspace.git.commitNewFiles.show",
            { folder: name },
          )}
          aria-expanded={open}
          testID={`commit-new-files-expand-${path}`}
        >
          <Text style={styles.muted}>{fileCount}</Text>
          <TreeChevron expanded={open} />
        </PressHighlight>
      </View>
      {open ? (
        <View style={styles.files}>
          {files.slice(0, shown).map((file) => (
            <TickRow
              key={file}
              label={path ? file.slice(path.length + 1) : file}
              files={[file]}
              picked={picked}
              onToggle={onToggle}
              indented
              testID={`commit-new-files-file-${file}`}
            />
          ))}
          {files.length > shown ? (
            <ShowMoreRow
              more={files.length - shown}
              onPress={showMore}
              indented
              testID={`commit-new-files-more-${path}`}
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function TickRow({
  label,
  files,
  picked,
  onToggle,
  indented = false,
  testID = `commit-new-files-file-${files[0]}`,
}: RowsProps & {
  label: string;
  files: readonly string[];
  indented?: boolean;
  testID?: string;
}) {
  const text = readablePath(label);
  const toggle = useCallback(() => onToggle(files), [files, onToggle]);
  const style = [styles.row, indented ? styles.fileRow : null];
  const name = <Text style={styles.name}>{text}</Text>;
  if (!picked) {
    return (
      <View style={style} testID={testID}>
        {name}
      </View>
    );
  }
  return (
    <CheckboxRow
      checked={tickOf(files, picked)}
      onToggle={toggle}
      accessibilityLabel={text}
      style={style}
      testID={testID}
    >
      {name}
    </CheckboxRow>
  );
}

function ShowMoreRow({
  more,
  onPress,
  indented = false,
  testID,
}: {
  more: number;
  onPress: () => void;
  indented?: boolean;
  testID: string;
}) {
  const { t } = useTranslation();
  return (
    <PressHighlight
      style={[styles.row, indented ? styles.fileRow : null]}
      onPress={onPress}
      accessibilityRole="button"
      testID={testID}
    >
      <Text style={styles.muted}>{t("workspace.git.commitNewFiles.showMore", { more })}</Text>
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  intro: {
    gap: theme.spacing[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexGrow: 1,
    flexShrink: 1,
    gap: theme.spacing[3],
    minHeight: CONTROL_HEIGHTS.md,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
  },
  fileRow: {
    paddingLeft: theme.spacing[8],
  },
  folder: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  expand: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
    minWidth: 64,
    paddingHorizontal: theme.spacing[4],
  },
  files: {
    paddingBottom: theme.spacing[1],
  },
  labels: {
    flex: 1,
    gap: theme.spacing[1],
  },
  name: {
    flexShrink: 1,
    flexGrow: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  folderName: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  muted: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  actions: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  action: {
    minWidth: 112,
  },
  actionCompact: {
    minWidth: 112,
    flexGrow: 1,
  },
}));
