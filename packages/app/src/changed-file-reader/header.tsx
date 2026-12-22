import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { DiffStat } from "@/components/diff-stat";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { SidebarCloseButton } from "@/components/headers/sidebar-close-button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  iconButtonChromeGlyphSize,
  mutedIconColorMapping,
} from "@/components/ui/icon-button-chrome";
import { WORKSPACE_SECONDARY_HEADER_HEIGHT } from "@/constants/layout";
import type { WorkingDiffMode } from "@/git/diff-document";
import type { DiffFileHeader } from "@/git/diff-snapshot";
import { FileHeaderMenu } from "@/git/file-header";
import { directorySuffix, fileNameForPath } from "@/git/file-header-presentation";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { WindowChromeSafeArea } from "@/utils/desktop-window";
import { resolveChangedFilePosition } from "./position";

const ThemedChevronLeft = withUnistyles(ChevronLeft);
const ThemedChevronRight = withUnistyles(ChevronRight);
const NO_SHORTCUT: ShortcutKey[] = [];
const TEST_ID = "changed-file-reader";

interface ChangedFileReaderHeaderProps {
  path: string;
  files: DiffFileHeader[];
  mode: WorkingDiffMode;
  onSelectPath: (path: string) => void;
  onClose: () => void;
}

/** The open file's name and size, its place among the changed files, and the way out. */
export function ChangedFileReaderHeader({
  path,
  files,
  mode,
  onSelectPath,
  onClose,
}: ChangedFileReaderHeaderProps) {
  const { t } = useTranslation();
  const position = useMemo(() => resolveChangedFilePosition(files, path), [files, path]);
  const { file, current, total, previousPath, nextPath } = position;
  return (
    <WindowChromeSafeArea placement="inline" style={styles.header} testID={`${TEST_ID}-header`}>
      <ChangedFileName path={path} file={file} mode={mode} />
      {file ? (
        <DiffStat
          additions={file.additions}
          deletions={file.deletions}
          testID={`${TEST_ID}-stat`}
        />
      ) : null}
      {current !== null && total > 1 ? (
        <Text style={styles.position} numberOfLines={1} testID={`${TEST_ID}-position`}>
          {t("workspace.git.diff.fileReader.position", { current, total })}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <StepButton direction="previous" path={previousPath} onSelectPath={onSelectPath} />
        <StepButton direction="next" path={nextPath} onSelectPath={onSelectPath} />
        <SidebarCloseButton
          label={t("workspace.git.diff.fileReader.close")}
          onPress={onClose}
          testID={`${TEST_ID}-close`}
        />
      </View>
    </WindowChromeSafeArea>
  );
}

/** Hold the name for what the file's own header offers in the full diff: open, copy, revert... */
function ChangedFileName({
  path,
  file,
  mode,
}: Pick<ChangedFileReaderHeaderProps, "path" | "mode"> & { file: DiffFileHeader | null }) {
  const name = (
    <View style={styles.name} accessible accessibilityLabel={path}>
      <Text style={styles.fileName} numberOfLines={1} testID={`${TEST_ID}-name`}>
        {fileNameForPath(path)}
      </Text>
      <Text style={styles.directory} numberOfLines={1} ellipsizeMode="head">
        {directorySuffix(path).trim()}
      </Text>
    </View>
  );
  if (!file) return name;
  return (
    <ContextMenu>
      <ContextMenuTrigger contextOnly style={styles.nameTrigger}>
        {name}
      </ContextMenuTrigger>
      <FileHeaderMenu {...mode} file={file} bodyVisible testID={TEST_ID} />
    </ContextMenu>
  );
}

function StepButton({
  direction,
  path,
  onSelectPath,
}: {
  direction: "previous" | "next";
  path: string | null;
  onSelectPath: (path: string) => void;
}) {
  const { t } = useTranslation();
  const label = t(`workspace.git.diff.fileReader.${direction}`);
  const handlePress = useCallback(() => {
    if (path) onSelectPath(path);
  }, [onSelectPath, path]);
  const Icon = direction === "previous" ? ThemedChevronLeft : ThemedChevronRight;
  return (
    <HeaderToggleButton
      onPress={handlePress}
      disabled={path === null}
      tooltipLabel={label}
      tooltipKeys={NO_SHORTCUT}
      tooltipSide="bottom"
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={`${TEST_ID}-${direction}`}
    >
      <Icon size={iconButtonChromeGlyphSize("large")} uniProps={mutedIconColorMapping} />
    </HeaderToggleButton>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    height: WORKSPACE_SECONDARY_HEADER_HEIGHT,
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    backgroundColor: theme.colors.canvasSidebar,
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  nameTrigger: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
  },
  name: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    justifyContent: "center",
    paddingLeft: theme.spacing[3],
  },
  fileName: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  directory: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  position: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    paddingRight: theme.spacing[1],
  },
}));
