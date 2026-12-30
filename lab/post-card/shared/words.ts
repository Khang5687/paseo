// Whether a post says what he approved, and what a card cannot show him.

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
