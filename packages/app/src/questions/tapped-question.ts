import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";

type AskedQuestion = Pick<AgentOpenQuestion, "id" | "label" | "title" | "body" | "pick">;

// iOS draws a line break inside a paragraph as U+2028.
const LINE_BREAK = /[\n\u2028]/;
const ASKED = /^❓/;
const ASKED_LABEL = /^❓\uFE0F?\s*(Q\d+)\b/iu;
const PICK = /^➡/;
/** A list draws its mark beside the text, except where it is no list to the renderer. */
const LIST_MARK = /^\s*(?:[-*+]\s+|\d+[.)]\s+)?(?:\[[ x]\]\s+)?/i;

/** Letters and digits only: the chat draws the question's Markdown, the question holds its source. */
function lettersOf(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();
}

function writtenLetters(markdown: string): string {
  return lettersOf(stripMarkdownToText(markdown));
}

/** The host drops "My pick:" from a pick, so the drawn line ends with what is left of it. */
function isPickLine(line: string, question: AskedQuestion): boolean {
  const firstLine = writtenLetters(question.pick?.split("\n")[0] ?? "");
  return firstLine !== "" && lettersOf(line).endsWith(firstLine);
}

function findAsked<Question extends AskedQuestion>(
  line: string,
  open: readonly Question[],
): Question | undefined {
  const label = ASKED_LABEL.exec(line)?.[1].toUpperCase();
  if (label) return open.find((question) => question.label?.toUpperCase() === label);
  const letters = lettersOf(line);
  // The longest title that fits: "Ship it" also starts the line of "Ship it now".
  let asked: Question | undefined;
  let longest = 0;
  for (const question of open) {
    const title = question.label ? "" : writtenLetters(question.title);
    if (title.length <= longest || !letters.startsWith(title)) continue;
    asked = question;
    longest = title.length;
  }
  return asked;
}

/** Whether a line of the Markdown starts with the drawn line. Two lines may be drawn as one. */
function hasLine(markdown: string, line: string): boolean {
  const lettersInLine = (text: string) => lettersOf(text.replace(LIST_MARK, ""));
  const wanted = lettersInLine(line);
  const lines = stripMarkdownToText(markdown).split("\n").map(lettersInLine);
  return lines.some((_, index) => lines.slice(index).join("").startsWith(wanted));
}

/**
 * The open question he tapped in a reply, from the text as drawn, up to and with the tapped line.
 * A question runs from its ❓ line to the end of its pick; the words before and after it belong to
 * none. Null when the question is not open any more.
 */
export function findTappedQuestion<Question extends AskedQuestion>(
  textThroughLine: string,
  open: readonly Question[],
): Question | null {
  const lines = textThroughLine.split(LINE_BREAK).map((line) => line.trim());
  const tapped = lines.at(-1) ?? "";
  if (!lettersOf(tapped)) return null;

  const askedAt = lines.findLastIndex((line) => ASKED.test(line));
  if (askedAt < 0) {
    // A code block or a table above cuts the drawn text off from the ❓ line.
    const picked = PICK.test(tapped) ? open.filter((question) => isPickLine(tapped, question)) : [];
    return picked.length === 1 ? picked[0] : null;
  }

  const question = findAsked(lines[askedAt], open);
  if (!question || askedAt === lines.length - 1) return question ?? null;
  if (PICK.test(tapped)) return isPickLine(tapped, question) ? question : null;
  const isUnderPick = lines.slice(askedAt).some((line) => PICK.test(line));
  const part = isUnderPick ? question.pick : `${question.title}\n${question.body}`;
  return hasLine(part ?? "", tapped) ? question : null;
}
