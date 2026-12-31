import type { AgentOpenQuestion, AgentQuestionAnswer } from "./messages.js";

/**
 * The line a client sends to answer one question. It names the label and title so the agent
 * cannot mix up which question it answers, and a pick carries the pick's own words, because "yes"
 * alone means nothing once the reply that asked has scrolled out of the agent's context. Those
 * words are quoted as the agent's: he did not say them, and no "yes" stands in front, where it
 * reads as his yes to the title. What he adds to the pick stands behind it as his own words. One
 * answer is one line, whatever he typed: a line break could start a line that names another
 * question. The words are fixed English: agents read them, and the host matches the label
 * (`question-words.ts` on the server), so they are not translated.
 */
export function formatAnswerLine(
  question: Pick<AgentOpenQuestion, "label" | "title" | "pick">,
  answer: Pick<AgentQuestionAnswer, "pick" | "text" | "files">,
  /** `features.questionGoWithPick` of the host the line goes to. */
  goWithPick: boolean,
): string {
  const files = answer.files?.length
    ? ` [files: ${answer.files.map((file) => file.fileName).join(", ")}]`
    : "";
  return `${lineHead(question)}${answerBody(question.pick, answer, goWithPick)}${files}`;
}

function lineHead({ label, title }: Pick<AgentOpenQuestion, "label" | "title">): string {
  return label ? `${label} (${title}) ` : `(${title}) `;
}

// The pick quoted there may name other questions.
const TAKES_PICK = /^(?:Q\d+ )?\(.*?\) (?:yes:|go with the agent's pick ")/;

/**
 * Whether a message, sent or not, answers the question as `formatAnswerLine` writes it. Words that
 * came in front, as after a Backspace, change nothing: the host still reads the answer.
 */
export function holdsAnswerLine(
  message: string,
  question: Pick<AgentOpenQuestion, "label" | "title">,
): boolean {
  const head = lineHead(question);
  return (
    message.includes(head) &&
    message.split(/\r?\n/).some((line) => {
      const at = line.indexOf(head);
      if (at < 0 || line.slice(at + head.length).trim() === "") return false;
      return at === 0 || (question.label !== null && !TAKES_PICK.test(line));
    })
  );
}

const oneLine = (text: string) => text.trim().replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");

const OWN_WORDS = ", and in my own words: ";

function pickWords(pick: string, goWithPick: boolean): string {
  // COMPAT(questionGoWithPick): a host without it keeps a question open when the pick in a
  // "go with" line holds a "?" or a word like "wait", so it gets "yes:" in front.
  return oneLine(`${goWithPick ? "go with" : "yes:"} the agent's pick "${pick.trim()}"`);
}

function answerBody(
  pick: string | null,
  answer: Pick<AgentQuestionAnswer, "pick" | "text">,
  goWithPick: boolean,
): string {
  const words = oneLine(answer.text);
  if (!answer.pick) return words;
  const picked = pick ? pickWords(pick, goWithPick) : "yes";
  return words ? picked + OWN_WORDS + words : picked;
}

/**
 * COMPAT(questionPickAndWords): fork, added 2026-12-30, remove after 2027-06-30. An app from before
 * sends only the pick of an answer that holds a pick and words, so the host keeps such an answer
 * as the words of its line, which that app shows and sends whole.
 */
export function toKeptAnswer(
  question: Pick<AgentOpenQuestion, "pick">,
  answer: AgentQuestionAnswer,
  goWithPick: boolean,
): AgentQuestionAnswer {
  if (!answer.pick || !question.pick || !answer.text.trim()) return answer;
  return {
    ...answer,
    pick: false,
    text: pickWords(question.pick, goWithPick) + OWN_WORDS + answer.text,
  };
}

/** The answer `toKeptAnswer` got; any other answer as it is. */
export function fromKeptAnswer(
  question: Pick<AgentOpenQuestion, "pick">,
  answer: AgentQuestionAnswer,
): AgentQuestionAnswer {
  if (answer.pick || !question.pick) return answer;
  for (const goWithPick of [true, false]) {
    const opening = pickWords(question.pick, goWithPick) + OWN_WORDS;
    if (!answer.text.startsWith(opening)) continue;
    const { draft: _draft, ...finished } = answer;
    return { ...finished, pick: true, text: answer.text.slice(opening.length) };
  }
  return answer;
}
