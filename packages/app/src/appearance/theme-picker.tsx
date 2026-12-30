import { AppearanceText as Text } from "@/appearance/text";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useContainerWidth } from "@/hooks/use-container-width";
import { useAppSettings } from "@/hooks/use-settings";
import type { Theme } from "@/styles/theme";
import type { SystemThemePreview } from "./theme-catalog";
import { useThemeOptions } from "./theme-options";

const PREVIEW_ASPECT_RATIO = 16 / 9;
const MIN_COLUMNS = 3;
const MAX_COLUMNS = 5;
/** The narrowest tile that holds "Midnight" on one line, in letter heights of its label. */
const MIN_TILE_WIDTH_IN_LETTERS = 7;

/** As many tiles in a row as keep the names whole. Before the first layout: 3 on a phone, else 5. */
function resolveThemeColumns(input: {
  width: number;
  fontSize: number;
  isCompact: boolean;
}): number {
  if (input.width <= 0) return input.isCompact ? MIN_COLUMNS : MAX_COLUMNS;
  const fitting = Math.floor(input.width / (input.fontSize * MIN_TILE_WIDTH_IN_LETTERS));
  return Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, fitting));
}

/**
 * Every theme as a tile with a small preview drawn from its own tokens. Picking a tile applies
 * the theme to the whole app at once. Settings → Appearance and first-run setup share it.
 */
export function ThemePicker() {
  const { t } = useTranslation();
  const options = useThemeOptions();
  const { onLayout, width } = useContainerWidth();
  const { settings } = useAppSettings();
  const isCompact = useIsCompactFormFactor();
  const columns = resolveThemeColumns({ width, fontSize: settings.uiBaseFontSize, isCompact });

  return (
    <View
      style={styles.grid}
      onLayout={onLayout}
      accessibilityRole="radiogroup"
      accessibilityLabel={t("settings.appearance.theme.title")}
    >
      {options.map((option) => (
        <ThemeTile
          key={option.key}
          label={option.label}
          selected={option.selected}
          onPress={option.select}
          previewTheme={option.previewTheme}
          columns={columns}
        />
      ))}
    </View>
  );
}

function ThemeTile({
  label,
  selected,
  onPress,
  previewTheme,
  columns,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  previewTheme: Theme | SystemThemePreview;
  columns: number;
}) {
  const cellStyle = useMemo(
    () => [styles.cell, { width: `${100 / columns}%` as const }],
    [columns],
  );
  const accessibilityState = useMemo(() => ({ checked: selected }), [selected]);
  const tileStyle = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.tile,
      hovered && !selected && styles.tileHovered,
      selected && styles.tileSelected,
    ],
    [selected],
  );
  return (
    <View style={cellStyle}>
      <PressHighlight
        style={tileStyle}
        onPress={onPress}
        accessibilityRole="radio"
        accessibilityLabel={label}
        accessibilityState={accessibilityState}
        aria-checked={selected}
      >
        <View style={styles.previewFrame}>
          {"colorScheme" in previewTheme ? (
            <ThemePreview theme={previewTheme} />
          ) : (
            <SplitThemePreview light={previewTheme.light} dark={previewTheme.dark} />
          )}
        </View>
        <Text style={styles.label} numberOfLines={2}>
          {label}
        </Text>
      </PressHighlight>
    </View>
  );
}

/** A sketch of the app — sidebar, a few lines of text and an accent bubble — in `theme`'s colors. */
function ThemePreview({ theme }: { theme: Theme }) {
  const colors = theme.colors;
  const previewStyles = useMemo(
    () => ({
      root: [styles.preview, { backgroundColor: colors.surface0 }],
      sidebar: [styles.previewSidebar, { backgroundColor: colors.surfaceSidebar }],
      mutedLine: { backgroundColor: colors.foregroundMuted },
      strongLine: { backgroundColor: colors.foreground },
      bubble: [styles.previewBubble, { backgroundColor: colors.accent }],
    }),
    [colors],
  );
  return (
    <View style={previewStyles.root}>
      <View style={previewStyles.sidebar}>
        <View style={[styles.previewLine, styles.sidebarLineWide, previewStyles.mutedLine]} />
        <View style={[styles.previewLine, styles.sidebarLineNarrow, previewStyles.mutedLine]} />
        <View style={[styles.previewLine, styles.sidebarLineMedium, previewStyles.mutedLine]} />
      </View>
      <View style={styles.previewMain}>
        <View style={[styles.previewTitle, previewStyles.strongLine]} />
        <View style={[styles.previewLine, styles.mainLineWide, previewStyles.mutedLine]} />
        <View style={[styles.previewLine, styles.mainLineNarrow, previewStyles.mutedLine]} />
        <View style={previewStyles.bubble} />
      </View>
    </View>
  );
}

/** "System" follows the OS: light on the left half, dark on the right. */
function SplitThemePreview({ light, dark }: SystemThemePreview) {
  return (
    <View style={styles.preview}>
      <ThemePreview theme={light} />
      <View style={styles.systemDarkHalf}>
        <View style={styles.systemDarkOffset}>
          <ThemePreview theme={dark} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Columns fill the row: each cell is a fixed fraction of it, and the half-gap padding on every
  // cell plus the negative margin here leaves exactly one gap between neighbors.
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    margin: -theme.spacing[2] / 2,
  },
  cell: {
    padding: theme.spacing[2] / 2,
  },
  tile: {
    padding: theme.spacing[1],
    gap: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[2],
    borderColor: "transparent",
  },
  tileHovered: {
    backgroundColor: theme.colors.surface2,
  },
  tileSelected: {
    borderColor: theme.colors.accent,
  },
  previewFrame: {
    borderRadius: theme.borderRadius.md,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  // As wide as its preview: with big text on a narrow phone "Midnight" needs all of it.
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  preview: {
    width: "100%",
    aspectRatio: PREVIEW_ASPECT_RATIO,
    flexDirection: "row",
    overflow: "hidden",
  },
  previewSidebar: {
    width: 24,
    paddingHorizontal: 4,
    paddingVertical: 5,
    gap: 3,
  },
  previewMain: {
    flex: 1,
    padding: 5,
    gap: 3,
  },
  previewLine: {
    height: 3,
    borderRadius: 1.5,
    opacity: 0.6,
  },
  previewTitle: {
    width: "55%",
    height: 4,
    borderRadius: 2,
  },
  sidebarLineWide: { width: "100%" },
  sidebarLineNarrow: { width: "60%" },
  sidebarLineMedium: { width: "80%" },
  mainLineWide: { width: "90%" },
  mainLineNarrow: { width: "65%" },
  previewBubble: {
    marginTop: "auto",
    alignSelf: "flex-end",
    width: "45%",
    height: 7,
    borderRadius: 3.5,
  },
  systemDarkHalf: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: "50%",
    width: "50%",
    overflow: "hidden",
  },
  // A full-width dark preview shifted left by half, so only its right half shows.
  systemDarkOffset: {
    width: "200%",
    marginLeft: "-100%",
  },
}));
