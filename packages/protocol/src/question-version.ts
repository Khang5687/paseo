interface QuestionWording {
  title: string;
  body: string;
  pick: string | null;
}

/**
 * Names the wording of a question: its title, body and pick. An answer keeps the version it was
 * given to (`AgentQuestionAnswer.questionVersion`), so a pick made on an older wording never
 * answers the label asked again with a new pick. FNV-1a: short, and the same on every device.
 */
export function questionVersion(question: QuestionWording): string {
  const text = JSON.stringify([question.title, question.body, question.pick]);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** False when the answer was given to another wording; an answer without a version always fits. */
export function answersThisWording(
  question: QuestionWording,
  answer: { questionVersion?: string },
): boolean {
  return !answer.questionVersion || answer.questionVersion === questionVersion(question);
}
