import type { VoiceTerms } from "../../voice-terms.js";

const SEND_WORD = "over";

/**
 * Words cloud speech-to-text should expect: the spoken send word "over" (`send-words.ts`), and
 * names and terms of the owner's work that general speech models get wrong. A site's `keyterms`
 * are added to these.
 */
export const DEFAULT_STT_KEYTERMS: readonly string[] = [
  "Paseo",
  "Omen",
  "Jarvis",
  "subagent",
  "worktree",
  "fork",
  "OMP",
  "Claude",
  "Opus",
  "FitUp",
  "Fretz",
  "Codex",
  "APK",
  "daemon",
  SEND_WORD,
];

/** The terms in order, without blanks, repeats in any case, or blocked words. */
function uniqueTerms(raw: readonly string[], blocked?: ReadonlySet<string>): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const term = value.trim();
    const key = term.toLowerCase();
    if (!term || seen.has(key) || (key !== SEND_WORD && blocked?.has(key))) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/** Defaults first, then the site's own, without blanks or repeats in any case. */
export function buildSttKeyterms(extra: readonly string[] | undefined): string[] {
  return uniqueTerms([...DEFAULT_STT_KEYTERMS, ...(extra ?? [])]);
}

/**
 * What one chat's speech-to-text should expect, most wanted first, since providers cut the end
 * off: the send word, the chat's word files (`speech/voice-terms.ts`), then `base`. A blocked
 * word is left out of all of them, except the send word.
 */
export function buildChatKeyterms(base: readonly string[], chat: VoiceTerms): string[] {
  return uniqueTerms([SEND_WORD, ...chat.terms.map((term) => term.word), ...base], chat.blocked);
}
