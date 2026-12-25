import type { TFunction } from "i18next";

/** What stands beside the hint on a phone: the screen's edge, the box's border and padding on both
 * sides, and the band of the fullscreen button. */
const BESIDE_HINT = 2 * (16 + 1 + 16) + 36;

/** A Chinese, Japanese or Korean letter is as wide as the text is high, any other about half. */
const WIDE_LETTER = /[\u1100-\u11ff\u2e80-\ud7af\uff00-\uffef]/;

function estimateWidth(text: string, fontSize: number): number {
  let letters = 0;
  for (const letter of text) letters += WIDE_LETTER.test(letter) ? 1 : 0.55;
  return letters * fontSize;
}

/**
 * The longest hint that fits on the one line of a phone's empty message box. The phone wraps a
 * longer one, and the box hides its second line.
 */
export function phoneMessageHint(t: TFunction, screenWidth: number, fontSize: number): string {
  const room = screenWidth - BESIDE_HINT;
  const fits = (hint: string) => estimateWidth(hint, fontSize) <= room;
  const whole = t("composer.placeholders.mobile");
  if (fits(whole)) return whole;
  const short = t("composer.placeholders.mobileShort");
  return fits(short) ? short : t("composer.placeholders.fallback");
}
