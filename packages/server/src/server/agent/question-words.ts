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
// A message that names no question answers the ones just asked when it is one of BLANKET_WORDS and
// nothing more than BLANKET_MORE behind it. Any other word is about something else: "go on with the rail".
const BLANKET_WORDS = [
  "yes",
  "y",
  "yep",
  "yeah",
  "yup",
  "ok",
  "okay",
  "sure",
  "go",
  "approved",
  "agreed",
  "lgtm",
];
const BLANKET_MORE = [
  "gwr",
  "ahead",
  "on",
  "for it",
  "do it",
  "do that",
  "do them",
  "do both",
  "do so",
  "please",
  "pls",
  "plz",
  "thanks",
  "thank you",
  "thx",
  "ty",
  "now",
  "then",
  "all",
  "both",
  "to all",
  "to both",
  "for all",
  "for both",
  "all of them",
  "both of them",
  "good",
  "great",
  "fine",
  "perfect",
  "nice",
  "cool",
  "sounds good",
  "looks good",
];
const BLANKET_MORE_PATTERNS = [
  String.raw`with\s+(?:(?:all|both)\s+)?(?:of\s+)?(?:it|that|them|(?:the|your|my)\s+(?:picks?|recommendations?))`,
];
// "gwr" means nothing else, so more words may follow it.
const GWR = /^gwr(?![\p{L}\p{N}])/iu;
const BLANKET_MAX_CHARS = 120;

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
const BLANKET = new RegExp(
  `^(?:${phrases(BLANKET_WORDS)})${NOT_BEFORE_WORD}(?:[^\\p{L}\\p{N}?]+(?:${phrases([...BLANKET_WORDS, ...BLANKET_MORE])}|${BLANKET_MORE_PATTERNS.join("|")})${NOT_BEFORE_WORD})*[^\\p{L}\\p{N}?]*$`,
  "iu",
);
const LABEL = /(?<![A-Za-z0-9])q(\d+)(?![A-Za-z0-9])/gi;
const LEADING_PUNCTUATION = /^[\s*_:：,;.\-–—]+/;
// What a card's "Go with pick" sends after the title: `go with the agent's pick "<its words>"`, and
// `, and in my own words: <his words>` behind it when he added some, which never reopen it.
// Older apps, and apps talking to a host without `features.questionGoWithPick`, send
// `yes: the agent's pick "<its words>"`, and apps before 2026-12-25 `yes: <its words>`.
const PICK_ANSWER = /^(?:yes\s*:|go with the agent's pick ")/iu;
// The file names a card adds to its answer; a file called "why.png" pushes nothing back.
const FILES_NOTE = /\s*\[files: .*\]\s*$/iu;

/** The parts of an open question the owner's message is read against. */
interface NamedQuestion {
  label: string | null;
  title: string;
}

/** Whether a message that names no question answers the ones just asked: "gwr", "yes do it", "ok, thanks". */
export function isBlanketAnswer(message: string): boolean {
  const text = message.trim();
  return text.length <= BLANKET_MAX_CHARS && (GWR.test(text) || BLANKET.test(text));
}

/** What the owner wrote about one label. */
export interface OwnerWords {
  /** His words, without the title and file names a card or he echoed around them. */
  text: string;
  answers: boolean;
}

// Curly apostrophes, so "don’t" matches "don't".
const foldQuotes = (text: string) => text.replace(/[\u2018\u2019]/g, "'");
const withoutLeading = (text: string) => text.replace(LEADING_PUNCTUATION, "");
// Whether a label's words say anything, joiners aside: "Q5 and Q6 yes" gives Q5 nothing.
const hasText = (text: string) =>
  /[\p{L}\p{N}\p{Extended_Pictographic}?]/u.test(
    text.replace(/(?<![\p{L}\p{N}])(?:and|và)(?![\p{L}\p{N}])/giu, ""),
  );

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

// Words that are an answer on their own, "(b)" or "(yes)", not a question's title.
function isAnswerWord(text: string): boolean {
  const words = text.trim();
  return ANSWER.test(words) && !PUSHBACK.test(words);
}

// The words after the question's own title, "(Theme) dark", as a card writes them; null when the
// text does not open with that title, or says nothing after it.
function wordsAfterTitle(said: string, title: string | undefined): string | null {
  if (title === undefined) return null;
  const text = withoutLeading(foldQuotes(said));
  const echo = foldQuotes(`(${title})`);
  if (text.slice(0, echo.length).toLowerCase() !== echo.toLowerCase()) return null;
  const rest = text.slice(echo.length);
  return hasText(rest) ? withoutLeading(rest).trim() : null;
}

// A label right behind a letter or number.
const GLUED_LABEL = /(?<=[\p{L}\p{N}])q(\d+)(?![A-Za-z0-9])/giu;

/**
 * Gives a card's answer its own line again when it was pasted right behind other words: "see what
 * we can doQ5 (Theme) yes". Only the question's own title after the label proves that; any other
 * label inside a word names nothing.
 */
function ungluedAnswers(message: string, open: readonly NamedQuestion[]): string {
  return message.replace(GLUED_LABEL, (label: string, number: string, index: number) => {
    const title = open.find((question) => question.label === `Q${number}`)?.title;
    const isAnswer = wordsAfterTitle(message.slice(index + label.length), title) !== null;
    return isAnswer ? `\n${label}` : label;
  });
}

/**
 * The labels a line names. A line that opens as a card writes it, "Q5 (title) …", answers Q5
 * alone: its title and its words may mention other questions ("Q5 (Same as Q3?) yes: like Q4 no")
 * without answering them. Another question in such a line counts only with its own title after
 * it, "Q5 (Theme) yes Q6 (Font) no", and never after a card's pick (PICK_ANSWER): the pick's own
 * words may quote it. Brackets that hold something else than the title, "Q1 (icons) yes, Q2 no", are the
 * owner's own shorthand, so every label after them counts.
 */
function namedLabels(line: string, open: readonly NamedQuestion[]): RegExpExecArray[] {
  const matches = [...line.matchAll(LABEL)];
  const first = matches[0];
  if (!first) return matches;
  const start = withoutLeading(line);
  if (open.some(({ label, title }) => label === null && wordsAfterTitle(start, title) !== null)) {
    return [];
  }
  if (withoutLeading(line.slice(0, first.index)) !== "") return matches;
  const after = (match: RegExpExecArray) => line.slice(match.index + match[0].length);
  const titleOf = (match: RegExpExecArray) =>
    open.find(({ label }) => label === `Q${match[1]}`)?.title;
  const said = withoutLeading(after(first));
  const words = wordsAfterTitle(said, titleOf(first));
  const length = bracketGroupLength(said);
  if (PICK_ANSWER.test(words ?? withoutLeading(length > 0 ? said.slice(length) : ""))) {
    return [first];
  }
  if (words === null) {
    const bracketEnd = line.length - said.length + length;
    return matches.filter((match) => match === first || match.index >= bracketEnd);
  }
  const others = matches.filter(
    (match) => match[1] !== first[1] && wordsAfterTitle(after(match), titleOf(match)) !== null,
  );
  return [first, ...others];
}

/**
 * The owner's words for each label a message names, the first time it names it. Per line: the
 * text after the label up to the next one; a label with nothing after it ("Q5 Q6 gwr",
 * "Q5, Q6: yes") takes the next label's text, else the text before it ("yes to Q5").
 */
export function wordsByLabel(
  message: string,
  open: readonly NamedQuestion[],
): Map<string, OwnerWords> {
  const words = new Map<string, OwnerWords>();
  for (const line of ungluedAnswers(message, open).split("\n")) {
    const matches = namedLabels(line, open);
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
      words.set(label, readWords(said, open.find((question) => question.label === label)?.title));
    });
  }
  return words;
}

// Drops the (title), [title] or **title** group the owner echoes after the label. A group that is
// itself an answer, "Q5 (b)", is kept without its brackets.
function stripTitle(said: string): string {
  let text = withoutLeading(foldQuotes(said));
  let length = bracketGroupLength(text);
  let inner = text.slice(1, length - 1);
  if (length === 0) {
    const bold = /^\*\*([^*\n]*)\*\*/.exec(text);
    length = bold?.[0].length ?? 0;
    inner = bold?.[1] ?? "";
  }
  if (length > 0) {
    inner = inner.trim();
    const kept = isAnswerWord(inner) ? inner : "";
    text = withoutLeading(`${kept} ${text.slice(length)}`);
  }
  return text.trim();
}

/**
 * Words answer a question unless they push back (a pushback word or a "?"); a bare label stays
 * open. Typed answers count, so an answer written in the questions bar closes its question (owner
 * Q397). A card's "Go with pick" (PICK_ANSWER) always answers, whatever the pick says
 * (`go with the agent's pick "ask again later?"`).
 */
function readWords(said: string, title: string | undefined): OwnerWords {
  const words = said.replace(FILES_NOTE, "");
  const text = wordsAfterTitle(words, title) ?? stripTitle(words);
  return { text, answers: PICK_ANSWER.test(text) || (text !== "" && !PUSHBACK.test(text)) };
}
