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

/** Stands for one uploaded file, on both sides. */
const FILE = "\uFFFC";

/** One link tag around a bare address, or around his own words, says the same in every way to write it. */
const links = (text: string): string =>
  text.replace(/\[URL([^\]]*)\]([^[]*)\[\/URL\]/gi, (_whole, options: string, label: string) => {
    const address = /^=(["']?)([^"']*)\1/.exec(options)?.[2];
    return address === undefined || address === label ? label : `${label} (${address})`;
  });

/** Spaces count once inside a line. Every line break stays. */
const lines = (text: string): string =>
  text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .join("\n")
    .trim();

export interface Approved {
  text: string;
  /** Set for a reply: XDA puts a quote of that person on top by itself. */
  to: string | null;
  files: number;
}

/**
 * Whether the source of the post on the page is what he approved. Only what the forum does by itself may differ:
 * one quote of the person he answers at the very top, link and name tags, and a file in the place of its mark.
 */
export function isSamePost({ text, to, files }: Approved, onPage: string): boolean {
  const uploaded = /\[ATTACH[^\]]*\]\d+\[\/ATTACH\]/gi;
  // A change to a live post names the files that are there already. Those have to be the same ones.
  const known = new Set(text.match(uploaded)?.map((tag) => tag.toLowerCase()));
  let marks = 0;
  const wanted = links(text).replace(/\[(?:VIDEO|IMAGE)\]/g, (mark) => {
    marks += 1;
    return marks <= files ? FILE : mark;
  });
  const body = links(onPage)
    .replace(/\[USER=\d+\]([^[]*)\[\/USER\]/gi, "$1")
    .replace(uploaded, (tag) => (known.has(tag.toLowerCase()) ? tag : FILE));
  // A file without a mark stands at the end.
  const same = (page: string): boolean => {
    const squeezed = (whole: string) => lines(whole).replace(/\s*\uFFFC\s*$/g, FILE);
    let rest = squeezed(page);
    for (let left = files - marks; left > 0; left -= 1) {
      if (!rest.endsWith(FILE)) return false;
      rest = squeezed(rest.slice(0, -1));
    }
    return rest === squeezed(wanted);
  };
  if (same(body)) return true;
  const quote = to === null ? null : /^\s*\[QUOTE="([^"\]]*)"\][\s\S]*?\[\/QUOTE\]/i.exec(body);
  return quote !== null && (quote[1] ?? "").split(", post:")[0]?.toLowerCase() === to?.toLowerCase() && same(body.slice(quote[0].length));
}

const HIDDEN =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffc]|\r(?!\n)|[\u{e0000}-\u{e0fff}]/gu;
const EMOJI_JOINER = /(?<=\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)\u200d(?=\p{Extended_Pictographic})/gu;

/** Characters that go out and do not show on the card, like "U+200F". Joiners inside an emoji are fine. */
export function hiddenCharacters(text: string): string[] {
  const found = text.replace(EMOJI_JOINER, "").match(HIDDEN) ?? [];
  return [...new Set(found.map((char) => `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`))];
}
