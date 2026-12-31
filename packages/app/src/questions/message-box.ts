import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { agentComposer } from "@/composer/agent-composer";
import { dictationStore } from "@/dictation";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { answerFilesAsAttachments, buildAnswerMessage } from "./answer-message";
import { findQuestionsAnsweredIn } from "./answer-store";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";
import { spokenAnswerKey } from "./spoken-answer";

/** Behind the last word: an offset is clamped to the text the box shows by then. */
const AT_THE_END = { start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER };

/** Brings the chat's message box on the screen with the cursor behind its words. */
export function showMessageBox(serverId: string, agentId: string): void {
  // The words are there also when the cursor cannot get there.
  void agentComposer(serverId, agentId)
    .focus({ selection: AT_THE_END })
    .catch(() => undefined);
}

/**
 * Puts every answer he gave in the chat's message box, one line each as Send writes them, behind
 * the words that are there, with his files. Nothing is sent. A question he is still speaking to
 * stays on its card, where his words land. False when that leaves nothing to put there.
 */
export async function moveAnswersToMessageBox(input: {
  serverId: string;
  agentId: string;
  questions: readonly AgentOpenQuestion[];
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined;
}): Promise<boolean> {
  const { serverId, agentId, questions, answerFor } = input;
  const draftKey = buildDraftStoreKey({ serverId, agentId });
  const store = useDraftStore.getState();
  await store.hydrateDraftInput({ draftKey });
  // Typing reaches the draft store a frame late; take what is in the box right now.
  store.flushDraftText(draftKey);
  const composer = agentComposer(serverId, agentId);
  const before = composer.getState().prompt.trimEnd();
  const { sessionsByTargetKey } = dictationStore.getState();
  // A second tap can come before the panel is gone.
  const moved = findQuestionsAnsweredIn({ serverId, agentId }, before);
  const message = buildAnswerMessage(
    questions.filter(
      ({ id }) =>
        !moved.includes(id) &&
        !(spokenAnswerKey({ serverId, agentId, questionId: id }) in sessionsByTargetKey),
    ),
    answerFor,
    hostReadsGoWithPick(serverId),
  );
  if (!message) return false;
  composer.changeAttachments((current) => {
    const here = new Set(
      current.flatMap((it) =>
        it.kind === "file" && it.attachment.type === "uploaded_file" ? it.attachment.id : [],
      ),
    );
    return [
      ...current,
      ...answerFilesAsAttachments(message.files.filter((file) => !here.has(file.id))),
    ];
  });
  composer.setPrompt(`${before ? `${before}\n` : ""}${message.text}\n\n`);
  if (message.isSpoken) composer.markSpoken();
  return true;
}
