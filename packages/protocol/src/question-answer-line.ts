import type { AgentOpenQuestion, AgentQuestionAnswer } from "./messages.js";

/**
 * The line a client sends to answer one question. It names the label and title so the agent
 * cannot mix up which question it answers, and a pick carries the pick's own words, because "yes"
 * alone means nothing once the reply that asked has scrolled out of the agent's context. Those
 * words are quoted as the agent's: he said yes to them, he did not say them. One
 * answer is one line, whatever he typed: a line break could start a line that names another
 * question. The words are fixed English: agents read them, and the host matches the label
 * (`question-words.ts` on the server), so they are not translated.
 */
export function formatAnswerLine(
  question: Pick<AgentOpenQuestion, "label" | "title" | "pick">,
  answer: Pick<AgentQuestionAnswer, "pick" | "text" | "files">,
): string {
  const head = question.label ? `${question.label} (${question.title})` : `(${question.title})`;
  const files = answer.files?.length
    ? ` [files: ${answer.files.map((file) => file.fileName).join(", ")}]`
    : "";
  return `${head} ${answerBody(question.pick, answer)}${files}`;
}

function answerBody(
  pick: string | null,
  answer: Pick<AgentQuestionAnswer, "pick" | "text">,
): string {
  let words = answer.text;
  if (answer.pick) words = pick ? `yes: the agent's pick "${pick.trim()}"` : "yes";
  return words.trim().replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
}
