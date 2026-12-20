/**
 * Whether the owner's words after a question label answer it. "Q12 yes" and "Q12 round chips
 * first" answer Q12; "Q12 why not both? research it" pushes back and leaves it open.
 *
 * agent-home's question log reads owner messages with the same rule and the same word lists
 * (agent-home `hooks/question-log/answer-words.json`, read by `judge()` in
 * `hooks/question-log/lib.ts`), so Paseo's purple count and agent-home's open questions agree.
 * The lists below are copies of that file: change both together.
 */
const ANSWER_WORDS = [
  "yes",
  "y",
  "yep",
  "yeah",
  "yup",
  "ok",
  "okay",
  "sure",
  "no",
  "nope",
  "nah",
  "gwr",
  "go",
  "go ahead",
  "do it",
  "agree",
  "agreed",
  "approved",
  "approve",
  "lgtm",
  "có",
  "ừ",
  "ừm",
  "ờ",
  "không",
  "đồng ý",
  "được",
];
const ANSWER_PATTERNS = [
  // An option letter alone, or followed by punctuation or a joining word: "a", "b, gwr". Not
  // "a better approach".
  String.raw`[a-d](?=\s*(?:$|[,.;:!)\]]|\s(?:and|but|plus|because|since|for|please|then|gwr|yes|ok)(?![\p{L}\p{N}])))`,
  String.raw`option\s+[a-d1-5](?![\p{L}\p{N}])`,
  String.raw`(?:the\s+)?(?:first|second|third|fourth|last|1st|2nd|3rd)(?![\p{L}\p{N}])`,
];
const PUSHBACK_WORDS = [
  "research",
  "challenge",
  "idk",
  "i don't know",
  "i dont know",
  "not sure",
  "unsure",
  "no idea",
  "why",
  "explain",
  "what do you mean",
  "more options",
  "other options",
  "think again",
  "rethink",
  "hm",
  "hmm",
  "wait",
  "later",
];
const PUSHBACK_PATTERNS = [String.raw`\?`];

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phrases = (list: readonly string[]) =>
  list
    .map((word) =>
      word
        .trim()
        .split(/\s+/)
        .map(escapeRegExp)
        .join(String.raw`\s+`),
    )
    .join("|");
const NOT_AFTER_WORD = String.raw`(?<![\p{L}\p{N}])`;
const NOT_BEFORE_WORD = String.raw`(?![\p{L}\p{N}])`;
const ANSWER = new RegExp(
  `^(?:(?:${phrases(ANSWER_WORDS)})${NOT_BEFORE_WORD}|${ANSWER_PATTERNS.map((p) => `(?:${p})`).join("|")})`,
  "iu",
);
const PUSHBACK = new RegExp(
  `${NOT_AFTER_WORD}(?:${phrases(PUSHBACK_WORDS)})${NOT_BEFORE_WORD}|${PUSHBACK_PATTERNS.map((p) => `(?:${p})`).join("|")}`,
  "iu",
);
const LABEL = /(?<![A-Za-z0-9])q(\d+)(?![A-Za-z0-9])/gi;
const LEADING_PUNCTUATION = /^[\s*_:：,;.\-–—]+/;

// Curly apostrophes, so "don’t" matches "don't".
const foldQuotes = (text: string) => text.replace(/[\u2018\u2019]/g, "'");
// Whether a label's words say anything, joiners aside: "Q5 and Q6 yes" gives Q5 nothing.
const hasText = (text: string) =>
  /[\p{L}\p{N}?]/u.test(text.replace(/(?<![\p{L}\p{N}])(?:and|và)(?![\p{L}\p{N}])/giu, ""));

/**
 * The owner's words for each label a message names, the first time it names it. Per line: the
 * text after the label up to the next one; a label with nothing after it ("Q5 Q6 gwr",
 * "Q5, Q6: yes") takes the next label's text, else the text before it ("yes to Q5").
 */
export function wordsByLabel(message: string): Map<string, string> {
  const words = new Map<string, string>();
  for (const line of message.split("\n")) {
    const matches = [...line.matchAll(LABEL)];
    const after = (index: number) =>
      line.slice(matches[index].index + matches[index][0].length, matches[index + 1]?.index);
    matches.forEach((match, index) => {
      const label = `Q${match[1]}`;
      if (words.has(label)) return;
      let said = after(index);
      for (let next = index + 1; !hasText(said) && next < matches.length; next += 1) {
        said = after(next);
      }
      if (!hasText(said)) said = line.slice(0, match.index).replace(LABEL, " ");
      words.set(label, said);
    });
  }
  return words;
}

const CLOSING_BRACKET: Record<string, string> = { "(": ")", "[": "]" };

// Length of the (…) or […] group that opens the text, brackets of the same kind nested inside it
// included: the questions box sends "Q5 (Ship #365 (tap recording) now?) yes". A group whose
// nesting never closes on its line ends at its first closing bracket.
function bracketGroupLength(text: string): number {
  const open = text[0];
  const close = CLOSING_BRACKET[open];
  if (!close) return 0;
  let depth = 0;
  let firstClose = 0;
  for (let index = 0; index < text.length && text[index] !== "\n"; index += 1) {
    if (text[index] === open) depth += 1;
    else if (text[index] === close) {
      depth -= 1;
      if (depth === 0) return index + 1;
      if (firstClose === 0) firstClose = index + 1;
    }
  }
  return firstClose;
}

// Drops the (title), [title] or **title** group the owner echoes after the label. A group that is
// itself an answer, "Q5 (b)", is kept without its brackets.
function stripTitle(said: string): string {
  let text = foldQuotes(said).replace(LEADING_PUNCTUATION, "");
  let length = bracketGroupLength(text);
  let inner = text.slice(1, length - 1);
  if (length === 0) {
    const bold = /^\*\*([^*\n]*)\*\*/.exec(text);
    length = bold?.[0].length ?? 0;
    inner = bold?.[1] ?? "";
  }
  if (length > 0) {
    inner = inner.trim();
    const kept = ANSWER.test(inner) && !PUSHBACK.test(inner) ? inner : "";
    text = `${kept} ${text.slice(length)}`.replace(LEADING_PUNCTUATION, "");
  }
  return text.trim();
}

/**
 * True when the owner's words for a label read as an answer: any words, unless they push back (a
 * pushback word or a "?"). A bare label stays open. Typed answers count, so an answer written in
 * the questions bar closes its question (owner Q397).
 */
export function readsAsAnswer(said: string): boolean {
  const text = stripTitle(said);
  return text !== "" && !PUSHBACK.test(text);
}
