/**
 * How Find reads a chat, shared by the host that lists the matches and the app that marks them, so
 * both agree on what a match is.
 */

/** Combining accents, for text that stores an accent as its own character after the letter. */
const COMBINING = "[\\u0300-\\u036f]*";

/** Every accented Latin letter by the plain letter it is built on, `đ` under `d`. */
let accentedLetters: ReadonlyMap<string, string> | undefined;

function lettersByBase(): ReadonlyMap<string, string> {
  if (accentedLetters) return accentedLetters;
  const letters = new Map<string, string>([["d", "đĐ"]]);
  const ranges = [
    [0xc0, 0x24f],
    [0x1e00, 0x1eff],
  ] as const;
  for (const [first, last] of ranges) {
    for (let code = first; code <= last; code += 1) {
      const letter = String.fromCharCode(code);
      const plain = letter.normalize("NFD");
      const base = plain.charAt(0).toLowerCase();
      if (plain.length > 1 && base >= "a" && base <= "z") {
        letters.set(base, (letters.get(base) ?? "") + letter);
      }
    }
  }
  accentedLetters = letters;
  return letters;
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function anyAccent(text: string): string {
  let source = "";
  for (const char of text) {
    const accented = lettersByBase().get(char.toLowerCase());
    if (accented) source += `[${char}${accented}]${COMBINING}`;
    else source += /[a-z]/i.test(char) ? char + COMBINING : literal(char);
  }
  return source;
}

export interface FindOptions {
  /**
   * Words typed without accents also match accented ones: "duoc" finds "được". Words typed with an
   * accent always match as typed.
   */
  anyAccent?: boolean;
}

/**
 * The pattern Find matches with, or null when there is nothing to search for: the words as typed,
 * in any case, with any white space between them. It has the `g` flag, so read it with `matchAll`
 * or reset `lastIndex`. A match never starts or ends with white space.
 */
export function findPattern(query: string, options: FindOptions = {}): RegExp | null {
  const words = query.trim();
  if (!words) return null;
  // eslint-disable-next-line no-control-regex
  const plain = options.anyAccent === true && /^[\u0000-\u007f]*$/.test(words);
  const source = words
    .split(/\s+/)
    .map(plain ? anyAccent : literal)
    .join("\\s+");
  return new RegExp(source, "giu");
}

export function countFindMatches(text: string, pattern: RegExp): number {
  let count = 0;
  pattern.lastIndex = 0;
  while (pattern.test(text)) count += 1;
  return count;
}

/** What `markdown-it` hands back, as far as Find reads it. */
export interface MarkdownToken {
  type: string;
  content: string;
  children: readonly MarkdownToken[] | null;
}

/**
 * The text a reader sees of a parsed reply, one string per rendered block. Blocks are searched one
 * by one, and the Markdown source is never searched whole, because a match across a block boundary
 * or on syntax the reader never sees cannot be marked.
 */
export function renderedTextBlocks(tokens: readonly MarkdownToken[]): string[] {
  return tokens
    .map((token) => {
      if (token.type === "inline") {
        return (token.children ?? [])
          .map((child) => {
            if (child.type === "text" || child.type === "code_inline") return child.content;
            if (child.type === "softbreak" || child.type === "hardbreak") return "\n";
            return "";
          })
          .join("");
      }
      if (token.type === "fence" || token.type === "code_block") return token.content;
      return "";
    })
    .filter(Boolean);
}
