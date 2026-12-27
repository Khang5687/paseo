/** `{total}`: a part of an early approved message that the agent fills in when its job is done. */
const BLANK = /\{([\p{L}\p{N}][\p{L}\p{N} _-]{0,29})\}/gu;

export interface Piece {
  text: string;
  /** Set for a blank: its name. */
  blank: string | null;
}

/** The text in order, cut at its blanks. `text` of a blank is `{name}` as it stands. */
export function splitBlanks(template: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const found of template.matchAll(BLANK)) {
    if (found.index > at) pieces.push({ text: template.slice(at, found.index), blank: null });
    pieces.push({ text: found[0], blank: found[1] ?? "" });
    at = found.index + found[0].length;
  }
  if (at < template.length) pieces.push({ text: template.slice(at), blank: null });
  return pieces;
}

export function blanksOf(texts: readonly string[]): string[] {
  const names = texts.flatMap((text) => splitBlanks(text).flatMap(({ blank }) => (blank === null ? [] : [blank])));
  return [...new Set(names)];
}

/** One pass, so a value that looks like a blank stays a value. A blank without a value stays as it is. */
export function fillIn(template: string, values: Readonly<Record<string, string>>): string {
  return splitBlanks(template)
    .map(({ text, blank }) => (blank !== null && Object.hasOwn(values, blank) ? values[blank] : text))
    .join("");
}
