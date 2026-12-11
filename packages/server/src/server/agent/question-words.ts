import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";

/**
 * Whether the owner's words after a question label answer it. "Q12 yes" answers Q12; "Q12 why
 * not both? research it" pushes back and leaves it open.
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
// A choice answer longer than this is a sentence about the question, not a pick.
const MAX_CHOICE_ANSWER_WORDS = 12;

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

// Drops the (title), [title] or **title** group the owner echoes after the label. A group that is
// itself an answer, "Q5 (b)", is kept without its brackets.
function stripTitle(said: string): string {
  let text = foldQuotes(said).replace(LEADING_PUNCTUATION, "");
  const group = /^(?:\(([^)\n]*)\)|\[([^\]\n]*)\]|\*\*([^*\n]*)\*\*)/.exec(text);
  if (group) {
    const inner = (group[1] ?? group[2] ?? group[3]).trim();
    const kept = ANSWER.test(inner) && !PUSHBACK.test(inner) ? inner : "";
    text = `${kept} ${text.slice(group[0].length)}`.replace(LEADING_PUNCTUATION, "");
  }
  return text.trim();
}

// What the question offers: bold or backticked options in its body and pick, and the parts of an
// "X or Y?" sentence of its body.
function choicesOf(question: AgentOpenQuestion): Set<string> {
  const choices = new Set<string>();
  const add = (raw: string) => {
    const choice = foldQuotes(raw)
      .toLowerCase()
      .replace(/[*`_?.!]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (choice.length >= 3 && choice.length <= 40 && choice.split(" ").length <= 5) {
      choices.add(choice);
    }
  };
  const marked = `${question.body}\n${question.pick ?? ""}`.matchAll(
    /\*\*([^*\n]+)\*\*|`([^`\n]+)`/g,
  );
  for (const match of marked) add(match[1] ?? match[2]);
  for (const sentence of question.body.split(/(?<=\?)\s/)) {
    if (!/\sor\s/i.test(sentence)) continue;
    for (const part of sentence.split(/,\s*(?:or\s+)?|\s+or\s+/i)) add(part);
  }
  return choices;
}

/**
 * True when the owner's words for a label read as an answer: no pushback word or "?", and they
 * start with an answer word or option, or name one of the question's choices in a few words. A
 * bare label and unclear free text stay open: a question left open costs less than one closed on
 * words that did not answer it.
 */
export function readsAsAnswer(said: string, question: AgentOpenQuestion): boolean {
  const text = stripTitle(said);
  if (!text || PUSHBACK.test(text)) return false;
  if (ANSWER.test(text)) return true;
  const lower = text.toLowerCase();
  if (lower.split(/\s+/).length > MAX_CHOICE_ANSWER_WORDS) return false;
  return [...choicesOf(question)].some((choice) =>
    new RegExp(
      `${NOT_AFTER_WORD}${escapeRegExp(choice).replace(/ /g, String.raw`\s+`)}${NOT_BEFORE_WORD}`,
      "iu",
    ).test(lower),
  );
}
