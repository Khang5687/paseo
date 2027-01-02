import { cleanup, render } from "@testing-library/react";
import { assert as assertProperty, asyncProperty, boolean, integer } from "fast-check";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { darkTheme } from "@/styles/theme";
import { ThemePicker } from "./theme-picker";

const NAMES = ["System", "Light", "Dark", "Midnight", "Pure black", "Claude", "Ghostty"];

vi.mock("./theme-options", () => ({
  useThemeOptions: () =>
    NAMES.map((label) => ({
      key: label,
      label,
      selected: label === "Dark",
      select: () => {},
      previewTheme: darkTheme,
    })),
}));
vi.mock("@/hooks/use-settings", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/use-settings")>()),
  useAppSettings: () => ({ settings: { uiBaseFontSize: 14 } }),
}));

afterEach(cleanup);

/** On how many lines a word of the name stands. */
function linesOf(text: Text, word: string): number {
  const range = document.createRange();
  const start = text.data.indexOf(word);
  range.setStart(text, start);
  range.setEnd(text, start + word.length);
  return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
}

/** The words that stand on more than one line in a picker this wide. */
async function brokenWords(width: number, compact: boolean): Promise<string[]> {
  const frame = document.createElement("div");
  frame.style.width = `${width}px`;
  document.body.append(frame);
  const { getByText } = render(
    <CompactViewportContext.Provider value={compact}>
      <ThemePicker />
    </CompactViewportContext.Provider>,
    { container: frame },
  );
  // The picker measures itself, and lays its tiles out again.
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  await new Promise((done) => requestAnimationFrame(done));
  const broken = NAMES.flatMap((name) => {
    const text = getByText(name).firstChild as Text;
    return name.split(" ").filter((word) => linesOf(text, word) > 1);
  });
  cleanup();
  frame.remove();
  return broken;
}

it("rule: no theme name breaks in the middle of a word, however wide the page is", async () => {
  await assertProperty(
    asyncProperty(integer({ min: 288, max: 900 }), boolean(), async (width, compact) => {
      expect(await brokenWords(width, compact)).toEqual([]);
    }),
  );
});

it("keeps Midnight whole in the settings of a Split View", async () => {
  expect(await brokenWords(288, false)).toEqual([]);
});
