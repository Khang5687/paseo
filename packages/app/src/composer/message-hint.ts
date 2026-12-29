import type { TFunction } from "i18next";

/** What stands beside the hint on a phone: the screen's edge, the box's border and padding on both
 * sides, and the band of the fullscreen button. */
const BESIDE_HINT = 2 * (16 + 1 + 16) + 36;

/** An @, and a Chinese, Japanese or Korean letter, is as wide as the text is high. */
const WIDE_LETTER = /[@\u1100-\u11ff\u2e80-\ud7af\uff00-\uffef]/;
const CYRILLIC_LETTER = /[\u0400-\u04ff]/;

/** The usual width of a letter, as a part of the text's height. */
function letterWidth(letter: string): number {
  if (WIDE_LETTER.test(letter)) return 1;
  return CYRILLIC_LETTER.test(letter) ? 0.58 : 0.51;
}

function estimateWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const letter of text) width += letterWidth(letter) * fontSize;
  return width;
}

/**
 * The longest hint that fits on the one line of a phone's empty message box. The phone wraps a
 * longer one, and the box hides its second line.
 */
export function phoneMessageHint(t: TFunction, screenWidth: number, fontSize: number): string {
  return longestThatFits(screenWidth, fontSize, [
    t("composer.placeholders.mobile"),
    t("composer.placeholders.mobileShort"),
    t("composer.placeholders.fallback"),
  ]);
}

/** The same for a subagent's box, which says so. Its name is on the line above the text. */
export function phoneSubagentHint(t: TFunction, screenWidth: number, fontSize: number): string {
  return longestThatFits(screenWidth, fontSize, [
    t("subagents.recipient.hintUnnamed"),
    t("composer.placeholders.fallback"),
  ]);
}

function longestThatFits(screenWidth: number, fontSize: number, hints: [string, ...string[]]) {
  const room = screenWidth - BESIDE_HINT;
  return hints.find((hint) => estimateWidth(hint, fontSize) <= room) ?? hints[hints.length - 1]!;
}
