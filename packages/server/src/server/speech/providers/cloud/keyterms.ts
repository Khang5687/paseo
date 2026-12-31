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
  "over",
];

/** Defaults first, then the site's own, without blanks or repeats in any case. */
export function buildSttKeyterms(extra: readonly string[] | undefined): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...DEFAULT_STT_KEYTERMS, ...(extra ?? [])]) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}
