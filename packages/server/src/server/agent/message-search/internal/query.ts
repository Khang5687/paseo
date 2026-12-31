import {
  fuzzyPolicyForToken,
  scoreMatch,
  type FuzzyPolicy,
} from "@getpaseo/protocol/search/text-match";
import { foldText } from "./fold.js";
import type { CompiledQuery } from "./store.js";

/** The trigram index holds three-character runs, so shorter terms are matched by scanning. */
const TRIGRAM = 3;
const TYPO_CANDIDATES_PER_TERM = 16;

function quote(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

/**
 * Every term must appear in the message, anywhere, as typed or as one of its typo alternatives.
 * Null when there is nothing to search for.
 */
export function compileQuery(
  terms: readonly string[],
  alternatives: ReadonlyMap<string, readonly string[]> = new Map(),
): CompiledQuery | null {
  const indexed: string[] = [];
  const contains: string[] = [];
  for (const term of terms) {
    if (term.length < TRIGRAM) {
      contains.push(term);
      continue;
    }
    const options = [term, ...(alternatives.get(term) ?? [])];
    indexed.push(
      options.length === 1
        ? quote(term)
        : `(${options.map((option) => quote(option)).join(" OR ")})`,
    );
  }
  if (indexed.length === 0 && contains.length === 0) return null;
  return { match: indexed.length > 0 ? indexed.join(" AND ") : null, contains };
}

/**
 * Terms long enough to mistype, each with the indexed words it could be a typo of: the first ones
 * in the order of `readWords`, which is called only when there is such a term.
 */
export function typoAlternatives(
  terms: readonly string[],
  readWords: () => Iterable<string>,
): Map<string, string[]> {
  const policies = terms.flatMap((term) => {
    const policy = fuzzyPolicyForToken(term);
    return policy ? [{ term, policy, mayMatch: letterFilter(term, policy) }] : [];
  });
  const alternatives = new Map<string, string[]>();
  if (policies.length === 0) return alternatives;
  for (const { term } of policies) alternatives.set(term, []);
  for (const word of readWords()) {
    let full = true;
    for (const { term, policy, mayMatch } of policies) {
      const found = alternatives.get(term)!;
      if (found.length >= TYPO_CANDIDATES_PER_TERM) continue;
      full = false;
      if (word === term || !mayMatch(word)) continue;
      if (scoreMatch(term, word, { fuzzy: policy, subsequence: false })) found.push(word);
    }
    if (full) break;
  }
  for (const [term, found] of alternatives) {
    if (found.length === 0) alternatives.delete(term);
  }
  return alternatives;
}

/**
 * A quick no for most words. An edit takes at most one letter of the term away and a swap takes
 * none, so a word that lacks more of its letters than that cannot match.
 */
function letterFilter(term: string, policy: FuzzyPolicy): (word: string) => boolean {
  const letters = [...new Set(term)];
  const mayLack = policy.transpositionsOnly ? 0 : policy.maxEdits;
  return (word) => {
    let lacking = 0;
    for (const letter of letters) {
      if (!word.includes(letter) && ++lacking > mayLack) return false;
    }
    return true;
  };
}

export interface Snippet {
  text: string;
  ranges: { start: number; end: number }[];
}

const SNIPPET_BEFORE = 60;
const SNIPPET_LENGTH = 200;

/**
 * A window of `text` around the first match, whitespace flattened to single-line spaces, with
 * every occurrence of any of `needles` (folded) marked. Offsets are into the returned text.
 */
export function buildSnippet(text: string, needles: readonly string[]): Snippet {
  const folded = foldText(text);
  let first = -1;
  for (const needle of needles) {
    const found = folded.indexOf(needle);
    if (found !== -1 && (first === -1 || found < first)) first = found;
  }
  let start = first <= SNIPPET_BEFORE ? 0 : first - SNIPPET_BEFORE;
  if (start > 0) {
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < first) start = space + 1;
  }
  const end = Math.min(text.length, start + SNIPPET_LENGTH);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  // One character for one character, so folded offsets stay valid.
  const body = text.slice(start, end).replace(/[\r\n\t\f\v]/g, " ");
  const window = folded.slice(start, end);
  const ranges: { start: number; end: number }[] = [];
  for (const needle of needles) {
    if (needle.length === 0) continue;
    let at = window.indexOf(needle);
    while (at !== -1) {
      ranges.push({ start: prefix.length + at, end: prefix.length + at + needle.length });
      at = window.indexOf(needle, at + needle.length);
    }
  }
  return { text: `${prefix}${body}${suffix}`, ranges: mergeRanges(ranges) };
}

function mergeRanges(ranges: { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = ranges.sort((left, right) => left.start - right.start);
  const merged: { start: number; end: number }[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
