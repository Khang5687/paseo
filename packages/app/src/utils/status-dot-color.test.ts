import { describe, expect, it } from "vitest";
import { darkTheme, DOT_COLOR_SWATCHES, lightTheme, type Theme } from "@/styles/theme";
import { getStatusDotColor } from "./status-dot-color";

// The real theme is a union of two frozen literal shapes; the helper only reads `colors`.
function withColors(base: Theme, colors: Partial<Theme["colors"]>): Theme {
  return { ...base, colors: { ...base.colors, ...colors } } as unknown as Theme;
}

describe("getStatusDotColor", () => {
  it.each([
    ["light", lightTheme],
    ["dark", darkTheme],
  ] as const)("paints needs_input with the Asks you colour on %s", (_name, base) => {
    expect(getStatusDotColor({ theme: base, bucket: "needs_input" })).toBe(
      DOT_COLOR_SWATCHES.purple.dark,
    );
    expect(
      getStatusDotColor({
        theme: withColors(base, { signature: DOT_COLOR_SWATCHES.orange.dark }),
        bucket: "needs_input",
      }),
    ).toBe(DOT_COLOR_SWATCHES.orange.dark);
  });

  it("paints a chat that waits only on commands teal by default, not the question purple", () => {
    const bucket = "needs_command";

    expect(getStatusDotColor({ theme: darkTheme, bucket })).toBe(DOT_COLOR_SWATCHES.teal.dark);
    expect(getStatusDotColor({ theme: lightTheme, bucket })).toBe(DOT_COLOR_SWATCHES.teal.light);
    expect(getStatusDotColor({ theme: darkTheme, bucket })).not.toBe(
      getStatusDotColor({ theme: darkTheme, bucket: "needs_input" }),
    );
  });

  it("paints waiting with its own colour, apart from running", () => {
    const theme = withColors(darkTheme, { statusDotWaiting: DOT_COLOR_SWATCHES.amber.dark });

    expect(getStatusDotColor({ theme, bucket: "waiting" })).toBe(DOT_COLOR_SWATCHES.amber.dark);
    expect(getStatusDotColor({ theme, bucket: "running" })).toBe(darkTheme.colors.statusDotRunning);
  });
});
