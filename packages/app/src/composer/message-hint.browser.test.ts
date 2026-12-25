import { assert as assertProperty, constantFrom, double, integer, property } from "fast-check";
import { afterEach, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { LANGUAGE_OPTIONS } from "@/i18n/locales";
import { phoneMessageHint } from "./message-hint";

const LANGUAGES = LANGUAGE_OPTIONS.map(({ value }) => value).filter((value) => value !== "system");

/** The room for text in the message box of a 360 wide phone, from an Android picture. */
const ROOM_AT_360 = 258;

const line = document.createElement("span");
line.style.cssText = "position: absolute; white-space: nowrap; font-family: sans-serif";

function drawnWidth(text: string, fontSize: number): number {
  document.body.append(line);
  line.style.fontSize = `${fontSize}px`;
  line.textContent = text;
  return line.getBoundingClientRect().width;
}

afterEach(() => line.remove());

it("rule: the hint of the empty message box is never cut, on any phone, text size and language", () => {
  assertProperty(
    property(
      constantFrom(...LANGUAGES),
      integer({ min: 320, max: 480 }),
      double({ min: 0.85, max: 2, noNaN: true }),
      (language, width, textSize) => {
        const fontSize = 16 * textSize;
        const hint = phoneMessageHint(i18n.getFixedT(language), width, fontSize);
        expect(drawnWidth(hint, fontSize)).toBeLessThanOrEqual(ROOM_AT_360 + width - 360);
      },
    ),
  );
});

it("keeps the whole hint where it fits, and shortens it on a small phone with large text", () => {
  const t = i18n.getFixedT("en");
  expect(phoneMessageHint(t, 360, 16)).toBe("Message, @files, /commands");
  expect(phoneMessageHint(t, 412, 16 * 1.3)).toBe("Message, @files, /commands");
  expect(phoneMessageHint(t, 360, 16 * 1.3)).toBe("Message, @ or /");
});
