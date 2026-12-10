import { describe, expect, it } from "vitest";
import { darkTheme, lightTheme, SIGNATURE_COLORS, type Theme } from "@/styles/theme";
import { getStatusDotColor } from "./status-dot-color";

// The real theme is a union of two frozen literal shapes; the helper only reads `colors`.
function withSignature(base: Theme, signature: string): Theme {
  return { ...base, colors: { ...base.colors, signature } } as unknown as Theme;
}

describe("getStatusDotColor", () => {
  it.each([
    ["light", lightTheme],
    ["dark", darkTheme],
  ] as const)("paints needs_input with the chosen signature color on %s", (_name, base) => {
    expect(getStatusDotColor({ theme: base, bucket: "needs_input" })).toBe(SIGNATURE_COLORS.purple);
    expect(
      getStatusDotColor({
        theme: withSignature(base, SIGNATURE_COLORS.orange),
        bucket: "needs_input",
      }),
    ).toBe(SIGNATURE_COLORS.orange);
  });

  it("leaves failed and running dots alone when the signature color changes", () => {
    const orange = withSignature(darkTheme, SIGNATURE_COLORS.orange);

    expect(getStatusDotColor({ theme: orange, bucket: "failed" })).toBe(
      darkTheme.colors.statusDotDanger,
    );
    expect(getStatusDotColor({ theme: orange, bucket: "running" })).toBe(
      darkTheme.colors.statusDotRunning,
    );
  });
});
