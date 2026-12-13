/**
 * Folds text for matching: lower case, accents removed, đ as d. Every code point folds to a string
 * of the same UTF-16 length, or stays as it is, so an offset in folded text is the same offset in
 * the original and a snippet can mark the original characters.
 */
export function foldText(text: string): string {
  let folded = "";
  for (const char of text) folded += foldChar(char);
  return folded;
}

const cache = new Map<string, string>();

function foldChar(char: string): string {
  if (char.charCodeAt(0) < 0x80) return char.toLowerCase();
  const known = cache.get(char);
  if (known !== undefined) return known;
  let folded = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (folded === "đ") folded = "d";
  if (folded.length !== char.length) {
    const lower = char.toLowerCase();
    folded = lower.length === char.length ? lower : char;
  }
  if (cache.size < 4096) cache.set(char, folded);
  return folded;
}

/** Words of folded text worth a typo match: letters and digits, 4 to 32 characters. */
export function foldedWords(folded: string): Set<string> {
  const words = new Set<string>();
  for (const match of folded.matchAll(/[\p{L}\p{N}]{4,32}/gu)) words.add(match[0]);
  return words;
}

/** The query's terms, folded. Quotes and other FTS syntax are plain characters here. */
export function queryTerms(query: string): string[] {
  return foldText(query)
    .split(/\s+/u)
    .filter((term) => term.length > 0);
}
