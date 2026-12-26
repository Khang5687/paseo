import { assert as assertProperty, constantFrom, integer, property } from "fast-check";
import { expect, it } from "vitest";
import { MAX_UI_BASE_FONT_SIZE, MIN_UI_BASE_FONT_SIZE } from "@/hooks/use-settings";
import { textLine } from "./text-line";
import { FONT_SIZE } from "./theme";

/** From the top of "Å" to the bottom of "g", as a part of the text size, in every system font. */
const LETTER_HEIGHT = 1.2;

it("rule: at any Interface size a row's line holds its letters whole, and the start size keeps its line", () => {
  assertProperty(
    property(
      integer({ min: MIN_UI_BASE_FONT_SIZE, max: MAX_UI_BASE_FONT_SIZE }),
      // The text size a computer and a phone start with.
      constantFrom(14, 15),
      // The lines the app gives its names. Keys and numbers, which have no tails, get 14.
      constantFrom(
        { text: "base", line: 18 },
        { text: "base", line: 20 },
        { text: "sm", line: 16 },
      ),
      (base, defaultSize, { text, line }) => {
        const size = Math.round((FONT_SIZE[text as "base" | "sm"] * base) / FONT_SIZE.base);
        const height = textLine({ fontSize: { base } }, line, defaultSize);
        expect(height).toBeGreaterThanOrEqual(size * LETTER_HEIGHT);
        if (base <= defaultSize) expect(height).toBe(line);
      },
    ),
  );
});
