// The spoken send words: "over" ends a message in over mode, "cancel" drops the message that
// is about to go. Both are English only and matched on the transcript, so case and
// punctuation never matter. Whisper-style STT writes "Over." or "Cancel!", never the bare word.

export const VOICE_SEND_MODES = ["auto", "over"] as const;

/**
 * `auto`: a finished utterance (1 s of quiet) is the message. `over`: utterances collect until
 * one ends with the word "over".
 */
export type VoiceSendMode = (typeof VOICE_SEND_MODES)[number];

export function parseVoiceSendMode(value: unknown): VoiceSendMode {
  return value === "over" ? "over" : "auto";
}

/**
 * "over" and what speech-to-text wrote for it: on earbuds Parakeet heard three spoken "over"s as
 * "Oba Ober Ober" (voice trace 2026-12-17). Only words that are not English words of their own,
 * so a sentence that really ends on one is rare. A regex source, matched case-insensitively.
 */
export const OVER_WORD = "(?:over|ober|oba|ova)";

// "over" as the last word: a word boundary before it, nothing but punctuation after it. Said
// twice ("Oba Ober.") both go. Commas and dashes in front of it go with it; a full stop stays
// with the sentence it ends.
const TRAILING_OVER = new RegExp(
  `^([\\s\\S]*?)[\\s,;:\\u2013\\u2014-]*(?<![\\p{L}\\p{N}'\\u2019])(?:${OVER_WORD}[\\s.!?,;:\\u2026]*)+$`,
  "iu",
);

/**
 * Splits off a closing "over" (or a mishearing of it, `OVER_WORD`). `over` is true only when it
 * is the last word of the utterance; "go over the plan", "overall", "cover" and "hangover" stay
 * plain text.
 */
export function takeOverWord(transcript: string): { over: boolean; text: string } {
  const trimmed = transcript.trim();
  const match = TRAILING_OVER.exec(trimmed);
  if (!match) return { over: false, text: trimmed };
  return { over: true, text: match[1].trim() };
}

const CANCEL_COMMAND = /^(?:please )?cancel(?: (?:it|that|this|the message))?(?: please)?$/;

/** The whole utterance is "cancel" (or "cancel that"); "cancel" inside a sentence is plain text. */
export function isCancelCommand(transcript: string): boolean {
  const words = transcript
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return CANCEL_COMMAND.test(words);
}
