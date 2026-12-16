/**
 * Stop words: while the agent speaks, only these words stop its voice (owner rule, Q243). Any
 * other speech while it speaks is side talk or the agent's own echo and stops nothing.
 *
 * A stop word counts only at the start of what was said, after fillers ("um, wait"). The words
 * after it in the same breath are the reply ("wait, run the tests" sends "run the tests").
 */

/** Phrases that stop the agent's voice, in the words the owner says them. */
export const VOICE_STOP_PHRASES: readonly string[] = [
  "hey jarvis",
  "jarvis",
  "hold on",
  "wait",
  "stop",
  // Also the send word: a lone "over" over the agent's voice stops it and sends what waits for
  // it (`resolveSpeechOverPlayback` in `voice-session.ts`). Mid-sentence it is plain talk.
  "over",
  "khoan",
  "dừng lại",
  "chờ đã",
  "thôi",
];

/** Fillers before a stop word, normalized ("ơ" and "à" lose their marks). */
const LEADING_FILLERS = new Set(["uh", "um", "uhm", "hmm", "oh", "ok", "okay", "o", "a"]);

export interface StopWordMatch {
  /** The phrase as listed in `VOICE_STOP_PHRASES`. */
  phrase: string;
  /** What followed the phrase, as spoken; empty for a bare stop word. */
  rest: string;
}

/** Spellings the recognizer swaps for the same word ("OK" for the agent's "okay"). */
const SAME_WORD: Readonly<Record<string, string>> = { ok: "okay" };

/** Lowercase, no punctuation, no Vietnamese marks: "Dừng lại," and "dung lai" compare equal. */
function normalizeWord(word: string): string {
  const plain = word
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/giu, "d")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}']/gu, "");
  return SAME_WORD[plain] ?? plain;
}

const PHRASE_WORDS: ReadonlyArray<{ phrase: string; words: string[] }> = VOICE_STOP_PHRASES.map(
  (phrase) => ({ phrase, words: phrase.split(" ").map(normalizeWord) }),
)
  // Longest first, so "hold on" is tried before any one-word phrase.
  .sort((left, right) => right.words.length - left.words.length);

function tokenize(text: string): Array<{ raw: string; word: string }> {
  return text
    .trim()
    .split(/\s+/)
    .map((raw) => ({ raw, word: normalizeWord(raw) }))
    .filter((token) => token.word.length > 0);
}

function phraseAt(words: string[], index: number): { phrase: string; length: number } | null {
  for (const candidate of PHRASE_WORDS) {
    const length = candidate.words.length;
    if (candidate.words.every((word, offset) => words[index + offset] === word)) {
      return { phrase: candidate.phrase, length };
    }
  }
  return null;
}

/**
 * The stop word that opens `transcript`, or null. Repeats ("wait, wait") and fillers before it are
 * skipped, so the reply starts at the first other word.
 */
export function matchStopWord(transcript: string): StopWordMatch | null {
  const tokens = tokenize(transcript);
  const words = tokens.map((token) => token.word);
  let index = 0;
  while (index < words.length && LEADING_FILLERS.has(words[index])) index += 1;
  const first = phraseAt(words, index);
  if (!first) return null;
  index += first.length;
  for (let next = phraseAt(words, index); next; next = phraseAt(words, index)) {
    index += next.length;
  }
  const rest = tokens
    .slice(index)
    .map((token) => token.raw)
    .join(" ")
    .replace(/^[^\p{L}\p{N}]+/u, "");
  return { phrase: first.phrase, rest };
}

/**
 * True when what was heard could be the agent's own voice: its words appear, in order and
 * together, in `speaking`. `minWords` keeps short answers that repeat the agent's words ("yes" to
 * "Options: yes, no") from counting as echo.
 */
export function isEchoOfSpeech(
  transcript: string,
  speaking: readonly string[],
  minWords = 1,
): boolean {
  const heard = tokenize(transcript).map((token) => token.word);
  if (heard.length < Math.max(1, minWords)) return false;
  return speaking.some((text) => {
    const spoken = tokenize(text).map((token) => token.word);
    for (let start = 0; start + heard.length <= spoken.length; start += 1) {
      if (heard.every((word, offset) => spoken[start + offset] === word)) return true;
    }
    return false;
  });
}

/** Words at the start of what was heard that decide whether it is the agent's echo. */
const ECHO_OPENING_WORDS = 3;

/**
 * True when what was heard opens with the agent's own voice coming back: its first words appear,
 * in order and together, in `speaking`. Only the opening is compared, so a long echo the
 * recognizer got partly wrong still counts. Fewer than `minWords` words never count: echo is the
 * agent's running speech and comes with the words around it, while the owner says "Stop." on its
 * own, or "yes" to an option the agent just read (`minWords` 3).
 */
export function opensWithEchoOfSpeech(
  transcript: string,
  speaking: readonly string[],
  minWords = 2,
): boolean {
  const opening = tokenize(transcript)
    .slice(0, ECHO_OPENING_WORDS)
    .map((token) => token.raw);
  if (opening.length < minWords) return false;
  return isEchoOfSpeech(opening.join(" "), speaking);
}
