// What changed in a text, word by word. Nothing here knows about chats or posts.

/** A piece of a text: in both, only in the new one, or only in the old one. */
export interface Piece {
  kind: "same" | "new" | "old";
  text: string;
}

/** Above this many word pairs the middle of two long texts counts as changed as a whole. */
const MAX_PAIRS = 1_000_000;

/** Words, runs of spaces, and each other sign by itself, so a new comma does not mark the word before it. */
const TOKENS = /\s+|[\p{L}\p{N}\p{M}_]+|[^\s\p{L}\p{N}\p{M}_]/gu;

/** What changed from `before` to `after`, word by word. "same" and "new" together are exactly `after`. */
export function changedWords(before: string, after: string): Piece[] {
  const a = before.match(TOKENS) ?? [];
  const b = after.match(TOKENS) ?? [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const pieces: Piece[] = [];
  const add = (kind: Piece["kind"], text: string): void => {
    const last = pieces.at(-1);
    if (last?.kind === kind) last.text += text;
    else if (text) pieces.push({ kind, text });
  };
  add("same", b.slice(0, start).join(""));
  middle(a.slice(start, a.length - end), b.slice(start, b.length - end), add);
  add("same", b.slice(b.length - end).join(""));
  return pieces;
}

function middle(a: readonly string[], b: readonly string[], add: (kind: Piece["kind"], text: string) => void): void {
  if (a.length * b.length > MAX_PAIRS) {
    add("old", a.join(""));
    add("new", b.join(""));
    return;
  }
  const width = b.length + 1;
  // common[i * width + j]: the longest run of words that a from i and b from j share.
  const common = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number): number => common[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      add("same", b[j] ?? "");
      i += 1;
      j += 1;
    } else if (j === b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1))) {
      add("old", a[i] ?? "");
      i += 1;
    } else {
      add("new", b[j] ?? "");
      j += 1;
    }
  }
}
