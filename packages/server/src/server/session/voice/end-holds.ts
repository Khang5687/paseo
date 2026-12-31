// Words that say the speaker is not finished. The send gate keeps listening when a transcript
// ends on one of them, because speech-to-text shows what the speaker said, not what he meant to
// say next. The lists are fixed on purpose: short, boring, and easy to correct in review.

/** Joining words and articles: a sentence rarely ends on them. English and Vietnamese. */
const CONNECTORS = new Set([
  // English
  "and",
  "but",
  "so",
  "or",
  "the",
  "a",
  "to",
  "with",
  "because",
  // Vietnamese
  "và",
  "rồi",
  "là",
  "mà",
  "thì",
  "nhưng",
  "với",
  "của",
  "cho",
  // A number word that is about to be followed by the number.
  "number",
  "số",
]);

// Said on purpose to ask for more time. They hold even with a full stop after them: "Wait." is
// not a finished thought.
const EXPLICIT_HOLD =
  /(?:^|\s)(?:(?<!can't )wait(?: a (?:sec|second|moment|minute))?|hold on(?: a (?:sec|second|moment|minute))?|hang on|let me think|khoan(?: đã)?|(?:chờ|đợi) (?:chút|đã|tí)|để (?:anh|em|tôi|mình) nghĩ(?: đã| chút| tí)?)$/u;

// The speech-to-text puts a full stop, question mark or ellipsis on a finished sentence.
const SENTENCE_END = /[.!?\u2026]["')\]\u201d]*$/u;

function words(transcript: string): string {
  return transcript
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\u2019\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when the transcript ends in a way that says more is coming: an explicit "wait" or
 * "khoan", or, with no sentence-ending punctuation after it, a joining word or a number.
 * A number counts only when the speech-to-text left the sentence open ("take number 42"), so
 * "open issue 42." is finished.
 */
export function endsUnfinished(transcript: string): boolean {
  const spoken = words(transcript);
  if (!spoken) return false;
  if (EXPLICIT_HOLD.test(spoken)) return true;
  if (SENTENCE_END.test(transcript.trim())) return false;
  const last = spoken.slice(spoken.lastIndexOf(" ") + 1);
  return CONNECTORS.has(last) || /^\d+$/.test(last);
}
