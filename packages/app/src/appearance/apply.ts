import { UnistylesRuntime } from "react-native-unistyles";
import {
  resolveSyntaxColors,
  type SyntaxColors,
  type SyntaxThemeId,
} from "@getpaseo/highlight/themes";
import {
  COMFORT_CONTENT_LINE_RATIO,
  CONTENT_LINE_RATIO,
  DEFAULT_UI_FONT_STACK,
  DOT_COLOR_SWATCHES,
  type DotColors,
  DEFAULT_MONO_FONT_STACK,
  FONT_SIZE,
  REGISTERED_THEMES,
  SIGNATURE_INK,
  themeContentMaxWidth,
  type Theme,
} from "@/styles/theme";
import { readableInk } from "@/utils/color";
import { applyRootUiFont } from "./apply-root-font";

const ALL_THEME_KEYS = Object.keys(REGISTERED_THEMES) as (keyof typeof REGISTERED_THEMES)[];

export interface AppearanceInput {
  uiFontFamily: string; // "" -> default stack
  monoFontFamily: string; // "" -> default stack
  uiBaseFontSize: number; // already clamped
  contentFontSize: number; // already clamped
  codeFontSize: number; // already clamped
  contentMaxWidth: number | undefined; // undefined fills the available width
  syntaxTheme: SyntaxThemeId;
  dotColors: DotColors;
  moreLineSpace: boolean; // the Comfort switch's wider lines in chat text
  biggerButtons: boolean; // the Comfort switch's 44pt targets on touch
}

/** The WCAG floor for text of normal size. */
const TEXT_CONTRAST = 4.5;

/** The dot tokens the Dot colours setting paints, for one scheme (see `DOT_COLOR_KINDS`). */
export function resolveDotColorTokens(dotColors: DotColors, scheme: "light" | "dark") {
  const pick = (kind: keyof DotColors): string => DOT_COLOR_SWATCHES[dotColors[kind]][scheme];
  const signature = pick("asksYou");
  return {
    signature,
    // Worked out here: on web a stylesheet sees the name of a colour, not the colour.
    signatureInk: readableInk(signature, SIGNATURE_INK, "#000000", TEXT_CONTRAST),
    statusDotCommand: pick("command"),
    statusDotRunning: pick("working"),
    statusDotWaiting: pick("waiting"),
    statusDotSuccess: pick("done"),
    statusDotDanger: pick("failed"),
    statusDotNewChat: pick("newChat"),
  };
}

/**
 * The chosen palette, with its comments lifted until they read on this theme's code box. Palettes
 * grey their comments out against their own background, which is darker or lighter than ours.
 */
export function resolveThemeSyntax(
  syntaxTheme: SyntaxThemeId,
  theme: {
    colorScheme: Theme["colorScheme"];
    colors: Pick<Theme["colors"], "surface2" | "foreground">;
  },
): SyntaxColors {
  const palette = resolveSyntaxColors(syntaxTheme, theme.colorScheme);
  const { surface2, foreground } = theme.colors;
  const lift = (ink: string) => readableInk(surface2, ink, foreground, TEXT_CONTRAST);
  return { ...palette, comment: lift(palette.comment), meta: lift(palette.meta) };
}

/**
 * Build the font-size ramp from the canonical `FONT_SIZE` ramp, scaled
 * proportionally from the requested base size so the type hierarchy is preserved
 * sizes. Deriving from the authored ramp — NOT the live (possibly already-scaled)
 * theme — makes `applyAppearance` idempotent: repeated applies never compound, and a
 * code-size change (base size unchanged) leaves the UI ramp at its authored values.
 * `code` is set absolutely to `codeSize`, never scaled by the UI factor — a separate
 * control on a separate semantic axis (mono/diff text).
 */
function scaleFontSize(
  uiBaseSize: number,
  contentSize: number,
  codeSize: number,
): Theme["fontSize"] {
  const r = uiBaseSize / FONT_SIZE.base;
  return {
    sm: Math.round(FONT_SIZE.sm * r),
    base: Math.round(FONT_SIZE.base * r),
    lg: Math.round(FONT_SIZE.lg * r),
    xl: Math.round(FONT_SIZE.xl * r),
    "2xl": Math.round(FONT_SIZE["2xl"] * r),
    "3xl": Math.round(FONT_SIZE["3xl"] * r),
    "4xl": Math.round(FONT_SIZE["4xl"] * r),
    content: contentSize, // absolute, NOT scaled
    code: codeSize, // absolute, NOT scaled
  };
}

/**
 * Patch every registered Unistyles theme with the user's appearance choices.
 * All keys in `ALL_THEME_KEYS` are patched because the active theme can change
 * and adaptive mode can flip light/dark — patching all keys keeps the active key
 * always current and makes ordering vs `setTheme`/`setAdaptiveThemes` irrelevant.
 *
 * The updater preserves the active theme wholesale (surfaces, accents,
 * terminal) and only patches the font ramp, content width, and syntax palette.
 * `updateTheme` replaces the stored theme rather than merging, so we spread
 * `...t` first.
 */
export function applyAppearance(input: AppearanceInput): void {
  const ui = input.uiFontFamily.trim() || DEFAULT_UI_FONT_STACK;
  const mono = input.monoFontFamily.trim() || DEFAULT_MONO_FONT_STACK;
  const diffLineHeight = Math.round(input.codeFontSize * 1.5); // couple to code size
  const contentMaxWidth = themeContentMaxWidth(input.contentMaxWidth);
  const contentLineRatio = input.moreLineSpace ? COMFORT_CONTENT_LINE_RATIO : CONTENT_LINE_RATIO;
  const activeTheme = UnistylesRuntime.themeName;
  // Unistyles web emits after each registry patch. Updating the mounted theme
  // first ensures subscribers receive its new numeric tokens in this render;
  // updating it last makes Pure black appear one committed value behind.
  const themeKeys = activeTheme
    ? [activeTheme, ...ALL_THEME_KEYS.filter((key) => key !== activeTheme)]
    : ALL_THEME_KEYS;

  for (const key of themeKeys) {
    UnistylesRuntime.updateTheme(key, (t) => {
      const fontFamily = { ui, mono };
      const fontSize = scaleFontSize(
        input.uiBaseFontSize,
        input.contentFontSize,
        input.codeFontSize,
      );
      const lineHeight = { ...t.lineHeight, diff: diffLineHeight };
      if (t.colorScheme === "light") {
        return {
          ...t,
          fontFamily,
          fontSize,
          lineHeight,
          contentLineRatio,
          biggerButtons: input.biggerButtons,
          contentMaxWidth,
          colors: {
            ...t.colors,
            ...resolveDotColorTokens(input.dotColors, "light"),
            syntax: resolveThemeSyntax(input.syntaxTheme, t),
          },
        };
      }
      return {
        ...t,
        fontFamily,
        fontSize,
        lineHeight,
        contentLineRatio,
        biggerButtons: input.biggerButtons,
        contentMaxWidth,
        colors: {
          ...t.colors,
          ...resolveDotColorTokens(input.dotColors, "dark"),
          syntax: resolveThemeSyntax(input.syntaxTheme, t),
        },
      };
    });
  }

  // Web: apply the UI font app-wide (RN-web stamps a default font on every text
  // element, so it can't be done through the theme alone). No-op on native.
  applyRootUiFont(ui);
}
