/** A piece of a text: in both, only in the new one, or only in the old one. */
export interface Piece {
  kind: "same" | "new" | "old";
  text: string;
}

/** Above this many word pairs the middle of two long texts counts as changed as a whole. */
const MAX_PAIRS = 1_000_000;

/** What changed from `before` to `after`, word by word. "same" and "new" together are exactly `after`. */
export function changedWords(before: string, after: string): Piece[] {
  const a = before.match(/\s+|\S+/g) ?? [];
  const b = after.match(/\s+|\S+/g) ?? [];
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

/**
 * A post's source with what a forum adds by itself taken out: a quote of the other person on top, a link tag
 * around a bare address, the number of an uploaded file, and spaces.
 */
function plain(text: string, hasQuote: boolean): string {
  let out = text.normalize("NFC");
  if (!hasQuote) out = out.replace(/\[QUOTE[^\]]*\][\s\S]*?\[\/QUOTE\]/gi, " ");
  return out
    .replace(/\[URL[^\]]*\]([^[]*)\[\/URL\]/gi, (whole, label: string) => {
      const address = /^\[URL=(["']?)([^\]"']*)\1/i.exec(whole)?.[2];
      return address === undefined || address === label ? label : `${label} (${address})`;
    })
    .replace(/\[(ATTACH|IMG|MEDIA|VIDEO)[^\]]*\]([^[]*\[\/\1\])?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether the page shows what he approved. */
export function isSamePost(approved: string, onPage: string): boolean {
  const hasQuote = /\[QUOTE/i.test(approved);
  return plain(approved, hasQuote) === plain(onPage, hasQuote);
}
