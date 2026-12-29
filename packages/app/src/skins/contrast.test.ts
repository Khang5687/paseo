import {
  assert as assertProperty,
  boolean,
  constantFrom,
  double,
  option,
  property,
  tuple,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import {
  blendOver,
  computeArtLimit,
  computeGateAlpha,
  contrastRatio,
  grayForLuminance,
  parseColor,
  relativeLuminance,
} from "./contrast";
import { THEME_OPTIONS } from "@/styles/theme";

const DARK_MUTED = parseColor("#A1A5A4");
const DARK_BASE = parseColor("#181B1A");
const LIGHT_MUTED = parseColor("#71717a");
const LIGHT_BASE = parseColor("#ffffff");

const BUILT_IN_THEMES = THEME_OPTIONS.flatMap((choice) =>
  "theme" in choice ? [{ name: choice.name, theme: choice.theme }] : [],
);
const share = double({ min: 0, max: 1, noNaN: true });

test("rule: a skin's picture is clearly visible, and the words over it stay readable", () => {
  assertProperty(
    property(
      constantFrom(...BUILT_IN_THEMES),
      // What the app measured of the picture: its darkest and brightest place, or nothing.
      option(tuple(share, share)),
      share,
      boolean(),
      ({ theme }, measured, place, moreContrast) => {
        const { surface0, foreground, foregroundMuted } = theme.colors;
        const [low, high] = measured ? measured.toSorted((a, b) => a - b) : [0, 1];
        const opacity = computeArtLimit({
          surface: surface0,
          foreground,
          foregroundMuted,
          colorScheme: theme.colorScheme,
          luminance: measured ? { low, high } : null,
          moreContrast,
        });
        if (!moreContrast) expect(opacity).toBeGreaterThan(0.15);

        const page = parseColor(surface0);
        const pixel = grayForLuminance(low + (high - low) * place);
        const shown = blendOver(page, pixel, 1 - opacity);
        const readable = moreContrast ? { words: 7, muted: 4.5 } : { words: 4.5, muted: 3 };
        for (const [color, needed] of [
          [foreground, readable.words],
          [foregroundMuted, readable.muted],
        ] as const) {
          const text = parseColor(color);
          // A theme whose words are fainter than that on its plain page shows no picture then.
          const plain = contrastRatio(text, page);
          expect(contrastRatio(text, shown)).toBeGreaterThanOrEqual(Math.min(needed, plain) - 1e-6);
        }
      },
    ),
  );
});

describe("parseColor", () => {
  it("parses hex forms", () => {
    expect(parseColor("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor("#181B1A")).toEqual({ r: 24, g: 27, b: 26, a: 1 });
    expect(parseColor("#00000080").a).toBeCloseTo(128 / 255, 5);
  });

  it("parses rgb and rgba", () => {
    expect(parseColor("rgb(10, 20, 30)")).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseColor("rgba(10, 20, 30, 0.5)")).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
  });

  it("rejects unsupported colors", () => {
    expect(() => parseColor("red")).toThrow();
  });
});

describe("wcag math", () => {
  it("matches the reference extremes", () => {
    expect(relativeLuminance({ r: 255, g: 255, b: 255 })).toBeCloseTo(1, 6);
    expect(relativeLuminance({ r: 0, g: 0, b: 0 })).toBe(0);
    expect(contrastRatio({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(21, 6);
  });

  it("round-trips gray luminance", () => {
    for (const luminance of [0, 0.05, 0.2, 0.5, 1]) {
      expect(relativeLuminance(grayForLuminance(luminance))).toBeCloseTo(luminance, 6);
    }
  });

  it("blends in gamma-encoded space", () => {
    const blended = blendOver({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }, 0.5);
    expect(blended.r).toBeCloseTo(127.5, 6);
  });
});

describe("computeGateAlpha", () => {
  it("needs about 0.86 for Paseo dark muted text over white art", () => {
    const alpha = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 1,
      target: 4.5,
    });
    expect(alpha).toBeGreaterThan(0.85);
    expect(alpha).toBeLessThan(0.87);
  });

  it("returns the smallest passing alpha", () => {
    const alpha = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 1,
      target: 4.5,
    });
    const art = grayForLuminance(1);
    expect(contrastRatio(DARK_MUTED, blendOver(DARK_BASE, art, alpha))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(DARK_MUTED, blendOver(DARK_BASE, art, alpha - 0.002))).toBeLessThan(4.5);
  });

  it("lowers alpha when the art is darker", () => {
    const white = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 1,
      target: 4.5,
    });
    const gray = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 0.3,
      target: 4.5,
    });
    expect(gray).toBeLessThan(white);
  });

  it("needs no scrim when the art is already dark enough", () => {
    expect(
      computeGateAlpha({ text: DARK_MUTED, base: DARK_BASE, artLuminance: 0.02, target: 4.5 }),
    ).toBe(0);
  });

  it("needs more alpha for target 7 than 4.5", () => {
    const normal = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 1,
      target: 4.5,
    });
    const more = computeGateAlpha({
      text: DARK_MUTED,
      base: DARK_BASE,
      artLuminance: 1,
      target: 7,
    });
    expect(more).toBeGreaterThan(normal);
    expect(more).toBeLessThanOrEqual(1);
  });

  it("gates light themes against the darkest art", () => {
    const black = computeGateAlpha({
      text: LIGHT_MUTED,
      base: LIGHT_BASE,
      artLuminance: 0,
      target: 4.5,
    });
    const bright = computeGateAlpha({
      text: LIGHT_MUTED,
      base: LIGHT_BASE,
      artLuminance: 0.6,
      target: 4.5,
    });
    expect(black).toBeGreaterThan(0.3);
    expect(black).toBeLessThan(1);
    expect(bright).toBeLessThan(black);
  });

  it("returns 1 when the opaque surface itself fails", () => {
    expect(
      computeGateAlpha({
        text: parseColor("#777777"),
        base: LIGHT_BASE,
        artLuminance: 0,
        target: 7,
      }),
    ).toBe(1);
  });
});

describe("computeArtLimit", () => {
  const LIGHT = {
    surface: "#ffffff",
    foreground: "#1a1a1e",
    foregroundMuted: "#71717a",
    colorScheme: "light" as const,
  };
  const DARK = {
    surface: "#181B1A",
    foreground: "#fafafa",
    foregroundMuted: "#A1A5A4",
    colorScheme: "dark" as const,
  };

  function worstCaseContrast(
    theme: typeof LIGHT | typeof DARK,
    text: string,
    limit: number,
    luminance: number,
  ) {
    const shown = blendOver(parseColor(theme.surface), grayForLuminance(luminance), 1 - limit);
    return contrastRatio(parseColor(text), shown);
  }

  it("keeps art visible on light themes with unmeasured art", () => {
    // Light muted grey is only 4.83:1 on white; a 4.5:1 floor for it would leave ~3% art.
    const limit = computeArtLimit({ ...LIGHT, luminance: null, moreContrast: false });
    expect(limit).toBeGreaterThan(0.15);
  });

  it("holds primary text at 4.5:1 and muted text at 3:1 at the limit", () => {
    for (const theme of [LIGHT, DARK]) {
      const worst = theme.colorScheme === "dark" ? 1 : 0;
      const limit = computeArtLimit({ ...theme, luminance: null, moreContrast: false });
      expect(worstCaseContrast(theme, theme.foreground, limit, worst)).toBeGreaterThanOrEqual(4.5);
      expect(worstCaseContrast(theme, theme.foregroundMuted, limit, worst)).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  it("holds 7:1 and 4.5:1 when the OS asks for more contrast", () => {
    for (const theme of [LIGHT, DARK]) {
      const worst = theme.colorScheme === "dark" ? 1 : 0;
      const standard = computeArtLimit({ ...theme, luminance: null, moreContrast: false });
      const more = computeArtLimit({ ...theme, luminance: null, moreContrast: true });
      expect(more).toBeLessThan(standard);
      expect(worstCaseContrast(theme, theme.foreground, more, worst)).toBeGreaterThanOrEqual(7);
      expect(worstCaseContrast(theme, theme.foregroundMuted, more, worst)).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  it("gates dark themes on the brightest art and light themes on the darkest", () => {
    const luminance = { low: 0.4, high: 0.2 };
    const measuredDark = computeArtLimit({ ...DARK, luminance, moreContrast: false });
    const measuredLight = computeArtLimit({ ...LIGHT, luminance, moreContrast: false });
    expect(measuredDark).toBeGreaterThan(
      computeArtLimit({ ...DARK, luminance: null, moreContrast: false }),
    );
    expect(measuredLight).toBeGreaterThan(
      computeArtLimit({ ...LIGHT, luminance: null, moreContrast: false }),
    );
  });
});

describe("built-in themes", () => {
  // The backdrop dims art to this limit over each theme's real tokens. Before the light-theme fix
  // the light theme showed ~3% art, which reads as no skin at all.
  it.each(BUILT_IN_THEMES)("$name leaves unmeasured skin art clearly visible", ({ theme }) => {
    const limit = computeArtLimit({
      surface: theme.colors.surface0,
      foreground: theme.colors.foreground,
      foregroundMuted: theme.colors.foregroundMuted,
      colorScheme: theme.colorScheme,
      luminance: null,
      moreContrast: false,
    });
    expect(limit).toBeGreaterThan(0.15);
  });
});
