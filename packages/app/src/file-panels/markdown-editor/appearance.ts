import type { Theme } from "@/styles/theme";
import type { LiveMarkdownAppearance } from "./controller";

/** Paseo's theme as the editor's `--ome-*` variables, matching the read-only Markdown preview. */
export function liveMarkdownAppearance(theme: Theme): LiveMarkdownAppearance {
  const { colors } = theme;
  const contentWidth =
    typeof theme.contentMaxWidth === "number"
      ? `${theme.contentMaxWidth}px`
      : theme.contentMaxWidth;
  return {
    colorScheme: theme.colorScheme,
    tokens: {
      "--ome-bg": colors.surface0,
      "--ome-fg": colors.foreground,
      "--ome-muted": colors.surface2,
      "--ome-muted-fg": colors.foregroundMuted,
      "--ome-border": colors.border,
      "--ome-accent": colors.accentBright,
      "--ome-danger": colors.destructive,
      "--ome-code-bg": colors.surface2,
      "--ome-state-hover": colors.surfaceHover,
      "--ome-state-selected": colors.surfaceSelected,
      "--ome-font": theme.fontFamily.ui,
      "--ome-font-mono": theme.fontFamily.mono,
      "--ome-font-size": `${theme.fontSize.base}px`,
      "--ome-content-width": String(contentWidth),
      "--ome-padding-x": `${theme.spacing[4]}px`,
      "--ome-padding-y": `${theme.spacing[4]}px`,
      "--ome-radius": `${theme.borderRadius.md}px`,
    },
  };
}
