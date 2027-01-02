import { assert as assertProperty, constantFrom, double, integer, property } from "fast-check";
import { afterEach, beforeAll, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { LANGUAGE_OPTIONS } from "@/i18n/locales";
import { phoneMessageHint, phoneSubagentHint } from "./message-hint";

const LANGUAGES = LANGUAGE_OPTIONS.map(({ value }) => value).filter((value) => value !== "system");

/** The room for text in the message box of a 360 wide phone, from an Android picture. */
const ROOM_AT_360 = 258;

const line = document.createElement("span");
// Arial's letters are about as wide as those of a phone's own font, and a phone does not round
// their width to whole pixels.
line.style.cssText =
  "position: absolute; white-space: nowrap; font-family: Arial, sans-serif; text-rendering: geometricPrecision";

function drawnWidth(text: string, fontSize: number): number {
  document.body.append(line);
  line.style.fontSize = `${fontSize}px`;
  line.textContent = text;
  return line.getBoundingClientRect().width;
}

// Fixed translators do not select a language, so request their resources first.
beforeAll(async () => {
  await i18n.loadLanguages(LANGUAGES);
});

afterEach(() => line.remove());

it("rule: the hint of the empty message box is never cut, on any phone, text size and language", () => {
  assertProperty(
    property(
      constantFrom(...LANGUAGES),
      integer({ min: 320, max: 480 }),
      double({ min: 0.85, max: 2, noNaN: true }),
      (language, width, textSize) => {
        const fontSize = 16 * textSize;
        for (const hintOf of [phoneMessageHint, phoneSubagentHint]) {
          const hint = hintOf(i18n.getFixedT(language), width, fontSize);
          expect(drawnWidth(hint, fontSize)).toBeLessThanOrEqual(ROOM_AT_360 + width - 360);
        }
      },
    ),
  );
});

it("says on an ordinary phone, at large text too, that the box writes to a subagent", () => {
  for (const language of LANGUAGES) {
    const t = i18n.getFixedT(language);
    for (const fontSize of [15, 18]) {
      expect(phoneSubagentHint(t, 360, fontSize)).toBe(t("subagents.recipient.hintUnnamed"));
    }
  }
});

// What an Android phone showed whole, and what it cut.
it("keeps the whole hint where it fits, and shortens it on a small phone with large text", () => {
  const t = i18n.getFixedT("en");
  expect(phoneMessageHint(t, 360, 16)).toBe("Message, @files, /commands");
  expect(phoneMessageHint(t, 412, 16 * 1.3)).toBe("Message, @files, /commands");
  expect(phoneMessageHint(t, 360, 16 * 1.3)).toBe("Message, @ or /");
  expect(phoneMessageHint(i18n.getFixedT("fr"), 360, 16)).toBe("Message, @fichiers, /commandes");
  expect(phoneMessageHint(i18n.getFixedT("ja"), 360, 16)).toBe("メッセージ、@、/");
});
