import { describe, expect, it } from "vitest";
import { blendOver, contrastRatio, parseColor } from "@/skins/contrast";
import { darkNikusTheme, REGISTERED_THEMES } from "@/styles/theme";
import { isWarmHour, msUntilWarmChange } from "./hours";
import { WARM_TINT_COLOR } from "./store";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("warm hours", () => {
  it.each([
    [18, 59, false, MINUTE],
    [19, 0, true, 12 * HOUR],
    [23, 30, true, 7.5 * HOUR],
    [0, 0, true, 7 * HOUR],
    [6, 59, true, MINUTE],
    [7, 0, false, 12 * HOUR],
  ])("at %i:%i warm is %s and changes in %i ms", (hour, minute, warm, wait) => {
    const now = new Date(2026, 11, 22, hour, minute);

    expect(isWarmHour(now)).toBe(warm);
    expect(msUntilWarmChange(now)).toBe(wait);
  });

  it("waits again rather than spinning when a timer fires a little early", () => {
    const now = new Date(2026, 11, 22, 18, 59, 59, 999);

    expect(isWarmHour(now)).toBe(false);
    expect(msUntilWarmChange(now)).toBe(1);
  });
});

function underTint(color: string) {
  const tint = parseColor(WARM_TINT_COLOR);
  return blendOver(tint, parseColor(color), tint.a);
}

describe("text under the warm tint", () => {
  it.each(Object.entries(REGISTERED_THEMES))("stays readable on %s", (_name, { colors }) => {
    const surface = underTint(colors.surface0);

    // The same limits the skins keep: body text 4.5:1, muted text 3:1.
    expect(contrastRatio(underTint(colors.foreground), surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(underTint(colors.foregroundMuted), surface)).toBeGreaterThanOrEqual(3);
  });

  it("keeps grey text at 4.5:1 with the softer dark, on the page and on cards", () => {
    const { foregroundMuted, surface0, surface1 } = darkNikusTheme.colors;

    for (const surface of [surface0, surface1]) {
      expect(contrastRatio(underTint(foregroundMuted), underTint(surface))).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
