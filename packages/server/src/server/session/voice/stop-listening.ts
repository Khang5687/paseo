// The spoken command that turns Voice mode fully off: "stop listening", "voice off", and a few
// Vietnamese phrases. A fixed list matched on the whole utterance, no model, in the same style as
// "cancel" (`send-words.ts`) and the navigation commands (`voice-navigate.ts`). A sentence that
// merely contains the words ("I told it to stop listening for events") is plain talk.

import { wordsOf } from "@getpaseo/protocol/voice/chat-match";
import { OVER_WORD } from "./send-words.js";

/** Said before the mic closes. */
export const VOICE_OFF_SPEECH = "Voice off.";

// `wordsOf` folds case, punctuation and diacritics, so the phrases are written in that folded
// form: "tắt nghe" and an STT line that dropped the accents are the same words. "đ" is a letter
// of its own, not a "d" with a mark, so it is folded by hand.
const STOP_PHRASES: ReadonlySet<string> = new Set([
  // English
  "stop listening",
  "stop listening to me",
  "voice off",
  // Vietnamese: "turn listening off", "don't listen any more", "turn the voice off"
  "tat nghe",
  "dung nghe nua",
  "tat giong noi",
]);

const LEAD_WORDS = /^(?:(?:ok|okay|hey|please|now|and|so|hay|lam on|xin) )+/;
// "over" (and its mishearings) ends a message in Say over mode; the Vietnamese particles are the
// polite endings.
const TRAIL_WORDS = new RegExp(`(?: (?:please|now|${OVER_WORD}|di|nhe|nha|a|nao|voi))+$`);

/** The whole utterance is a stop-listening phrase, with filler words and STT punctuation allowed. */
export function isStopListeningCommand(transcript: string): boolean {
  const spoken = wordsOf(transcript)
    .join(" ")
    .replace(/đ/g, "d")
    .replace(LEAD_WORDS, "")
    .replace(TRAIL_WORDS, "");
  return STOP_PHRASES.has(spoken);
}
