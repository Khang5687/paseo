/**
 * An agent puts its own open questions on hold while they wait on something, with a reply line
 * that starts with ⏸️:
 *
 *   ⏸️ Q742 Q743 Q744: after the demo page
 *
 * The daemon keeps the questions open but marks them held (`features.questionHold`), so they
 * leave the purple count, Needs you and voice; asking a label again with ❓ clears the hold. The
 * app shows the line as one small gray line. Same line-start contract as the ❓ that asks a
 * question and the ✖️ that withdraws one: a ⏸️ after a bullet, indent or quote is prose.
 */

/** One ⏸️ line: the questions it holds and why. */
export interface QuestionHoldLine {
  labels: string[];
  /** The agent's words after the colon; empty when it gave none. */
  reason: string;
}

// Labels may be bold and separated by spaces, commas, "·", "&" or "and". The variation selector
// is optional, like the ➡️ pick marker's.
const HOLD_LINE = /^\u23F8\uFE0F?((?:[\s*_,·&]*(?:and\s+)?Q\d+\b[*_]*)+)\s*[:\-–—]?\s*(.*)$/iu;
const LABEL = /Q\d+/gi;

/** One ⏸️ line, or null. */
export function parseHoldLine(line: string): QuestionHoldLine | null {
  const match = HOLD_LINE.exec(line);
  if (!match) return null;
  const labels = [...new Set([...match[1].matchAll(LABEL)].map((label) => label[0].toUpperCase()))];
  return { labels, reason: match[2].trim() };
}

/** A question the agent put on hold: still open, but not waiting on the user. */
export function isQuestionHeld(question: { hold?: unknown }): boolean {
  return question.hold != null;
}

/** The open questions that wait on the user now, leaving out the held ones. */
export function countUnheldQuestions(
  questions: readonly { hold?: unknown }[] | null | undefined,
): number {
  return (questions ?? []).filter((question) => !isQuestionHeld(question)).length;
}
