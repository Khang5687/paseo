/**
 * An agent closes its own open questions the owner answered in plain words, without naming the
 * label, with a reply line that starts with ✅:
 *
 *   ✅ Q818: answered, you said "q828 yes"
 *   ✅ Q818 Q819: answered, you said "go with both"
 *
 * The daemon closes the questions like a user answer does (`features.questionAnswered`); the app
 * shows the line as one small gray line, "Q818 answered", without the agent's note. Same
 * line-start contract as the ❓ that asks a question, the ✖️ that withdraws one and the ⏸️ that
 * holds one: a ✅ after a bullet, indent or quote is prose.
 */

/** One ✅ line: the questions it closes and the agent's note. */
export interface QuestionAnsweredLine {
  labels: string[];
  /** The agent's words after the labels; empty when it gave none. The app does not show it. */
  note: string;
}

// Labels may be bold and separated by spaces, commas, "·", "&" or "and". The variation selector
// is optional, like the ➡️ pick marker's.
const ANSWERED_LINE =
  /^\u2705\uFE0F?((?:[\s*_,·&]*(?:and[\s*_]+)?Q\d+\b[*_]*)+)\s*[:\-–—]?\s*(.*)$/iu;
const LABEL = /Q\d+/gi;

/** One ✅ line, or null. */
export function parseAnsweredLine(line: string): QuestionAnsweredLine | null {
  const match = ANSWERED_LINE.exec(line);
  if (!match) return null;
  const labels = [...new Set([...match[1].matchAll(LABEL)].map((label) => label[0].toUpperCase()))];
  return { labels, note: match[2].trim() };
}
