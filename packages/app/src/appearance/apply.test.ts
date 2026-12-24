import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  darkHighlightColors,
  resolveSyntaxColors,
  SYNTAX_THEME_IDS,
  type SyntaxColors,
} from "@getpaseo/highlight/themes";
import { assert as assertProperty, constantFrom, property } from "fast-check";
import {
  DEFAULT_DOT_COLORS,
  DEFAULT_UI_FONT_STACK,
  DOT_COLOR_SWATCHES,
  REGISTERED_THEMES,
  type Theme,
} from "@/styles/theme";
import { contrastRatio } from "@/utils/color";
import { applyAppearance, resolveThemeSyntax, type AppearanceInput } from "./apply";

// Override the global react-native-unistyles mock (vitest.setup.ts) so that
// UnistylesRuntime.updateTheme is a spy that records (themeName, updater) calls.
const { runtime, updateTheme } = vi.hoisted(() => {
  const updateThemeSpy = vi.fn();
  return {
    runtime: { themeName: undefined as string | undefined, updateTheme: updateThemeSpy },
    updateTheme: updateThemeSpy,
  };
});
vi.mock("react-native-unistyles", () => ({ UnistylesRuntime: runtime }));

const ALL_THEME_KEYS = Object.keys(REGISTERED_THEMES);

// The signature of the updater passed to UnistylesRuntime.updateTheme.
type ThemeUpdater = (theme: FakeTheme) => FakeTheme;

// The subset of the theme shape the updater reads / spreads. The real Theme type
// is a frozen `as const` literal; the updater only touches these fields. Casting a
// fake of this shape through `unknown` to ThemeUpdater's param is test-only.
interface FakeTheme {
  colorScheme: "light" | "dark";
  fontFamily: { ui: string; mono: string };
  fontSize: {
    code: number;
    content: number;
    sm: number;
    base: number;
    lg: number;
    xl: number;
    "2xl": number;
    "3xl": number;
    "4xl": number;
  };
  lineHeight: { diff: number };
  contentLineRatio: number;
  contentMaxWidth: Theme["contentMaxWidth"];
  colors: {
    foreground: string;
    surface2: string;
    signature: string;
    statusDotCommand?: string;
    statusDotWaiting?: string;
    syntax: Record<string, string>;
  };
}

function makeFakeTheme(): FakeTheme {
  return {
    colorScheme: "dark",
    fontFamily: { ui: "seed-ui-stack", mono: "seed-mono-stack" },
    fontSize: {
      code: 12,
      content: 15,
      sm: 12,
      base: 14,
      lg: 16,
      xl: 18,
      "2xl": 20,
      "3xl": 22,
      "4xl": 26,
    },
    lineHeight: { diff: 22 },
    contentLineRatio: 1.4,
    contentMaxWidth: 820,
    colors: { foreground: "#fff", surface2: "#27272a", signature: "#seed", syntax: {} },
  };
}

function makeInput(overrides: Partial<AppearanceInput> = {}): AppearanceInput {
  return {
    uiFontFamily: "",
    monoFontFamily: "",
    uiBaseFontSize: 14,
    contentFontSize: 15,
    codeFontSize: 12,
    contentMaxWidth: 820,
    syntaxTheme: "one",
    dotColors: DEFAULT_DOT_COLORS,
    moreLineSpace: false,
    biggerButtons: false,
    ...overrides,
  };
}

// Run a single captured updater (default the first) against a fresh fake theme.
function runCapturedUpdater(call = 0): FakeTheme {
  const updater = updateTheme.mock.calls[call]?.[1] as unknown as ThemeUpdater;
  return updater(makeFakeTheme());
}

describe("applyAppearance", () => {
  beforeEach(() => {
    updateTheme.mockClear();
    runtime.themeName = undefined;
  });

  it("patches every registered Unistyles theme exactly once", () => {
    applyAppearance(makeInput());

    expect(updateTheme).toHaveBeenCalledTimes(ALL_THEME_KEYS.length);
    expect(updateTheme.mock.calls.map((call) => call[0])).toEqual([...ALL_THEME_KEYS]);
  });

  it("patches the active theme before inactive registry entries", () => {
    runtime.themeName = "darkPureBlack";

    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    expect(updateTheme.mock.calls.map((call) => call[0])).toEqual([
      "darkPureBlack",
      ...ALL_THEME_KEYS.filter((key) => key !== "darkPureBlack"),
    ]);
  });

  it.each([
    [1600, "1600px"],
    [undefined, "100%"],
  ])("uses a CSS variable-compatible width on web for %s", (contentMaxWidth, cssWidth) => {
    applyAppearance(makeInput({ contentMaxWidth }));

    expect(runCapturedUpdater().contentMaxWidth).toBe(cssWidth);
  });

  it("sets chat lines further apart on every theme, and leaves code lines alone", () => {
    applyAppearance(makeInput({ moreLineSpace: true }));

    for (let call = 0; call < ALL_THEME_KEYS.length; call++) {
      const theme = runCapturedUpdater(call);
      expect(theme.contentLineRatio).toBe(1.6);
      expect(theme.lineHeight.diff).toBe(18);
    }

    updateTheme.mockClear();
    applyAppearance(makeInput());
    expect(runCapturedUpdater().contentLineRatio).toBe(1.4);
  });

  it("resolves an empty UI font family to the default stack", () => {
    applyAppearance(makeInput({ uiFontFamily: "" }));

    expect(runCapturedUpdater().fontFamily.ui).toBe(DEFAULT_UI_FONT_STACK);
  });

  it("passes a non-empty UI font family through trimmed", () => {
    applyAppearance(makeInput({ uiFontFamily: "  Menlo  " }));

    expect(runCapturedUpdater().fontFamily.ui).toBe("Menlo");
  });

  it("scales the whole UI ramp proportionally while preserving ratios", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(15);
    expect(fontSize.sm).toBe(13);
    expect(fontSize.lg).toBe(17);
    expect(fontSize.xl).toBe(19);
    expect(fontSize["4xl"]).toBe(28);
  });

  it("derives the UI ramp from the canonical sizes, not the live theme (no compounding)", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 15 }));

    // Simulate a theme whose fontSize was already scaled by a prior apply; the
    // updater must ignore it and rebuild from the authored FONT_SIZE ramp.
    const updater = updateTheme.mock.calls[0]?.[1] as unknown as ThemeUpdater;
    const alreadyScaled = makeFakeTheme();
    alreadyScaled.fontSize = {
      code: 4,
      content: 4,
      sm: 4,
      base: 4,
      lg: 4,
      xl: 4,
      "2xl": 4,
      "3xl": 4,
      "4xl": 4,
    };

    const { fontSize } = updater(alreadyScaled);
    expect(fontSize.base).toBe(15); // rebuilt from FONT_SIZE, not the live value of 4
    expect(fontSize.lg).toBe(17);
  });

  it("leaves the UI ramp at authored sizes when only the code size changes", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, codeFontSize: 10 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(14);
    expect(fontSize.lg).toBe(16);
    expect(fontSize.sm).toBe(12);
    expect(fontSize.code).toBe(10);
  });

  it("sets content size independently of the interface and code sizes", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, contentFontSize: 19, codeFontSize: 10 }));

    const { fontSize } = runCapturedUpdater();
    expect(fontSize.base).toBe(14);
    expect(fontSize.content).toBe(19);
    expect(fontSize.code).toBe(10);
  });

  it("sets fontSize.code to codeFontSize regardless of the UI font size", () => {
    applyAppearance(makeInput({ uiBaseFontSize: 14, codeFontSize: 18 }));

    expect(runCapturedUpdater().fontSize.code).toBe(18);
  });

  it("couples lineHeight.diff to the code font size", () => {
    applyAppearance(makeInput({ codeFontSize: 18 }));

    expect(runCapturedUpdater().lineHeight.diff).toBe(Math.round(18 * 1.5)); // 27
  });

  it.each([
    ["purple", DOT_COLOR_SWATCHES.purple.dark],
    ["orange", DOT_COLOR_SWATCHES.orange.dark],
  ] as const)("paints colors.signature %s on every registered theme", (name, color) => {
    applyAppearance(makeInput({ dotColors: { ...DEFAULT_DOT_COLORS, asksYou: name } }));

    for (let call = 0; call < ALL_THEME_KEYS.length; call++) {
      expect(runCapturedUpdater(call).colors.signature).toBe(color);
    }
  });

  it("paints each Dot colours row into its own token, apart from Asks you", () => {
    applyAppearance(
      makeInput({ dotColors: { ...DEFAULT_DOT_COLORS, command: "pink", waiting: "amber" } }),
    );

    const { colors } = runCapturedUpdater();
    expect(colors.signature).toBe(DOT_COLOR_SWATCHES.purple.dark);
    expect(colors.statusDotCommand).toBe(DOT_COLOR_SWATCHES.pink.dark);
    expect(colors.statusDotWaiting).toBe(DOT_COLOR_SWATCHES.amber.dark);
  });

  it("swaps colors.syntax to the resolved palette for the named theme", () => {
    applyAppearance(makeInput({ syntaxTheme: "dracula" }));

    // Its comments are lifted to read on the code box, so they are not the palette's own.
    const { comment, meta, ...syntax } = runCapturedUpdater().colors.syntax as SyntaxColors;
    expect(resolveSyntaxColors("dracula", "dark")).toMatchObject(syntax);
    expect(contrastRatio(comment, "#27272a")).toBeGreaterThanOrEqual(4.5);
    expect(meta).toBe(comment);
  });

  it("resolves a syntax theme using the theme's own color scheme", () => {
    applyAppearance(makeInput({ syntaxTheme: "github" }));

    // makeFakeTheme().colorScheme === "dark" -> github resolves to the dark palette.
    expect(runCapturedUpdater().colors.syntax).toEqual(darkHighlightColors);
    expect(runCapturedUpdater().colors.syntax).toEqual(resolveSyntaxColors("github", "dark"));
  });
});

const themeKeys = constantFrom(
  ...(Object.keys(REGISTERED_THEMES) as (keyof typeof REGISTERED_THEMES)[]),
);

it("rule: a comment in a code box is easy to read, whatever theme and code colors he picks", () => {
  assertProperty(
    property(themeKeys, constantFrom(...SYNTAX_THEME_IDS), (key, syntaxTheme) => {
      updateTheme.mockClear();
      applyAppearance(makeInput({ syntaxTheme }));
      const [, updater] = updateTheme.mock.calls.find(([name]) => name === key)!;
      const { colors } = (updater as (theme: Theme) => Theme)(REGISTERED_THEMES[key]);
      // WCAG's floor for text of this size.
      expect(contrastRatio(colors.syntax.comment, colors.surface2)).toBeGreaterThanOrEqual(4.5);
    }),
  );
});

it("lifts One's comments on Ghostty's grey box", () => {
  const { colors } = REGISTERED_THEMES.darkGhostty;
  const { comment } = resolveThemeSyntax("one", { colorScheme: "dark", colors });
  expect(contrastRatio("#5c6370", colors.surface2)).toBeLessThan(2.5);
  expect(contrastRatio(comment, colors.surface2)).toBeGreaterThanOrEqual(4.5);
});
