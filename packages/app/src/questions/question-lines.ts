import { parseAnsweredLine, type QuestionAnsweredLine } from "@getpaseo/protocol/question-answered";
import { parseHoldLine, type QuestionHoldLine } from "@getpaseo/protocol/question-hold";
import { parseWithdrawLine, type WithdrawnQuestion } from "@getpaseo/protocol/question-withdraw";
import type { StreamItem } from "@/types/stream";

export type ReplySegment =
  | { kind: "markdown"; text: string }
  | { kind: "withdrawn"; questions: WithdrawnQuestion[] }
  | { kind: "held"; holds: QuestionHoldLine[] }
  | { kind: "answered"; labels: string[] }
  | { kind: "heldTag"; label: string }
  | { kind: "elsewhere"; line: string };

/** Which question lines the host acts on, so the chat never shows a state the host lacks. */
export interface QuestionLineOptions {
  /** `features.questionWithdraw`: ✖️ lines become gray "withdrawn" lines. */
  withdraw: boolean;
  /** `features.questionHold`: ⏸️ lines become gray "on hold" lines. */
  hold: boolean;
  /** `features.questionAnswered`: ✅ lines become gray "answered" lines. */
  answered: boolean;
  /** Labels the agent has on hold now: the ❓ lines that ask them get an "on hold" tag. */
  heldLabels?: ReadonlySet<string> | null;
  /** ❓ lines, as written, whose question another chat has open: each gets "Asked in …". */
  elsewhereLines?: { has(line: string): boolean; readonly size: number } | null;
}

const FENCE = /^\s{0,3}(```|~~~)/;
const ASKED_LABEL = /^❓[*_\s]*(Q\d+)\b/i;

function mayHaveQuestionLines(text: string, options: QuestionLineOptions): boolean {
  return (
    (options.withdraw && text.includes("\u2716")) ||
    (options.hold && text.includes("\u23F8")) ||
    (options.answered && text.includes("\u2705")) ||
    ((options.heldLabels?.size ?? 0) + (options.elsewhereLines?.size ?? 0) > 0 &&
      text.includes("❓"))
  );
}

/**
 * Splits a reply into Markdown and the question lines the chat shows its own way: ✖️ lines as
 * small gray "Q630 withdrawn → Q653" lines, ⏸️ lines as "Q742 · Q743 on hold: reason" lines, ✅ lines as "Q818 answered" lines,
 * an "on hold" tag before each ❓ line whose question is held now, and "Asked in …" before each
 * ❓ line whose question another chat has open. A line inside a code fence
 * stays code. While the reply streams, its last line may still be growing ("✖️ Q6"), so it stays
 * Markdown until the next line starts. Returns one Markdown segment when nothing applies.
 */
export function splitQuestionLines(
  text: string,
  streaming: boolean,
  options: QuestionLineOptions,
): ReplySegment[] {
  if (!mayHaveQuestionLines(text, options)) return [{ kind: "markdown", text }];
  const lines = text.split("\n");
  const complete = streaming ? lines.length - 1 : lines.length;
  const segments: ReplySegment[] = [];
  let markdown: string[] = [];
  let fence: string | null = null;
  const flushMarkdown = () => {
    const joined = markdown.join("\n").replace(/^\n+|\n+$/g, "");
    if (joined.trim()) segments.push({ kind: "markdown", text: joined });
    markdown = [];
  };
  lines.forEach((line, index) => {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    const parsed = fence === null && index < complete ? parseQuestionLine(line, options) : null;
    if (parsed) {
      flushMarkdown();
      addQuestionLine(segments, parsed);
    }
    // The tag and the "Asked in" line sit above their ❓ line, which stays Markdown.
    if (!parsed || parsed.kind === "heldTag" || parsed.kind === "elsewhere") markdown.push(line);
  });
  flushMarkdown();
  return segments.length > 0 ? segments : [{ kind: "markdown", text }];
}

type QuestionLine =
  | { kind: "withdrawn"; question: WithdrawnQuestion }
  | { kind: "held"; hold: QuestionHoldLine }
  | { kind: "answered"; line: QuestionAnsweredLine }
  | { kind: "heldTag"; label: string }
  | { kind: "elsewhere"; line: string };

function parseQuestionLine(line: string, options: QuestionLineOptions): QuestionLine | null {
  const withdrawn = options.withdraw ? parseWithdrawLine(line) : null;
  if (withdrawn) return { kind: "withdrawn", question: withdrawn };
  const hold = options.hold ? parseHoldLine(line) : null;
  if (hold) return { kind: "held", hold };
  const answered = options.answered ? parseAnsweredLine(line) : null;
  if (answered) return { kind: "answered", line: answered };
  const written = line.trimEnd();
  if (options.elsewhereLines?.has(written)) return { kind: "elsewhere", line: written };
  const label = options.heldLabels ? ASKED_LABEL.exec(line)?.[1].toUpperCase() : undefined;
  return label && options.heldLabels?.has(label) ? { kind: "heldTag", label } : null;
}

/** Consecutive withdraw, hold or answered lines share one group, so they render as one list. */
function addQuestionLine(segments: ReplySegment[], line: QuestionLine): void {
  const last = segments.at(-1);
  if (line.kind === "withdrawn") {
    // A label repeated in one group says nothing new, and the group keys its lines by label.
    if (last?.kind !== "withdrawn")
      segments.push({ kind: "withdrawn", questions: [line.question] });
    else if (!last.questions.some((question) => question.label === line.question.label)) {
      last.questions.push(line.question);
    }
  } else if (line.kind === "held") {
    if (last?.kind === "held") last.holds.push(line.hold);
    else segments.push({ kind: "held", holds: [line.hold] });
  } else if (line.kind === "answered") {
    // The agent's note is not shown, so consecutive lines are one list of labels.
    const labels = line.line.labels;
    if (last?.kind !== "answered") segments.push({ kind: "answered", labels: [...labels] });
    else last.labels.push(...labels.filter((label) => !last.labels.includes(label)));
  } else {
    segments.push(line);
  }
}

/**
 * The newest loaded reply that asks `label` with a ❓ line, or null. `items` may hold the tail
 * and the head in any order; the latest timestamp wins, since a question asked again replaces
 * its earlier copy.
 */
export function findQuestionMessageId(items: readonly StreamItem[], label: string): string | null {
  const asks = new RegExp(`^❓[*_\\s]*${label}\\b`, "im");
  let found: { id: string; at: number } | null = null;
  for (const item of items) {
    if (item.kind !== "assistant_message" || !asks.test(item.text)) continue;
    const at = item.timestamp.getTime();
    if (!found || at >= found.at) found = { id: item.id, at };
  }
  return found?.id ?? null;
}
