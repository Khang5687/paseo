import { useSyncExternalStore } from "react";
import { parseChatDraftKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import { answerKey, findQuestionsAnsweredIn } from "./answer-store";

// Answers he moved to the chat's message box, to add more before he sends them. The box is the only
// record of that: while its text holds a question's line the card steps aside, and once he deletes
// the line the card is back with its answer.

interface InTheBox {
  drafts: unknown;
  sessions: unknown;
  keys: ReadonlySet<string>;
}

let last: InTheBox = { drafts: null, sessions: null, keys: new Set() };

/** The cards (`answerKey`) whose answers stand in their chat's message box. */
export function getAnswersInMessageBox(): ReadonlySet<string> {
  const { drafts } = useDraftStore.getState();
  const { sessions } = useSessionStore.getState();
  if (last.drafts === drafts && last.sessions === sessions) return last.keys;
  const found = Object.entries(drafts).flatMap(([draftKey, { lifecycle, input }]) => {
    const chat = lifecycle === "active" && input.text ? parseChatDraftKey(draftKey) : null;
    if (!chat) return [];
    return findQuestionsAnsweredIn(chat, input.text).map((id) =>
      answerKey(chat.serverId, chat.agentId, id),
    );
  });
  const isSame = found.length === last.keys.size && found.every((key) => last.keys.has(key));
  last = { drafts, sessions, keys: isSame ? last.keys : new Set(found) };
  return last.keys;
}

function subscribe(listener: () => void): () => void {
  const stops = [useDraftStore.subscribe(listener), useSessionStore.subscribe(listener)];
  return () => stops.forEach((stop) => stop());
}

/** `getAnswersInMessageBox`; the set keeps its identity until a card moves. */
export function useAnswersInMessageBox(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getAnswersInMessageBox, getAnswersInMessageBox);
}
