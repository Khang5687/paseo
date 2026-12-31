import { useSyncExternalStore } from "react";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { listQuestionsOnTheWay, useOutboxStore } from "@/composer/outbox/store";
import { useSessionStore } from "@/stores/session-store";
import { answerKey, findQuestionsAnsweredIn } from "./answer-store";

type OutboxEntries = ReturnType<typeof useOutboxStore.getState>["entries"];
type Agents = ReadonlyMap<string, { openQuestions?: AgentOpenQuestion[] }>;

interface OnTheWay {
  entries: unknown;
  waiting: unknown;
  sessions: unknown;
  keys: ReadonlySet<string>;
}

let last: OnTheWay = { entries: null, waiting: null, sessions: null, keys: new Set() };

/** Answers that went out from the message box, in a message with more in it. */
function listInOutgoingMessages(entries: OutboxEntries): string[] {
  return Object.values(entries).flatMap(({ serverId, agentId, questionIds, failure, text }) =>
    questionIds || failure !== null
      ? []
      : findQuestionsAnsweredIn({ serverId, agentId }, text).map((questionId) =>
          answerKey(serverId, agentId, questionId),
        ),
  );
}

/** Answers in a message that waits in its agent's queue. */
function listQueued(serverId: string, agents: Agents, keys: string[]): void {
  for (const [agentId, { openQuestions }] of agents) {
    for (const question of openQuestions ?? []) {
      if (question.queued) keys.push(answerKey(serverId, agentId, question.id));
    }
  }
}

/** `useQuestionsOnTheWay`, as it is now. */
export function getQuestionsOnTheWay(): ReadonlySet<string> {
  const { entries, waiting } = useOutboxStore.getState();
  const { sessions } = useSessionStore.getState();
  if (last.entries === entries && last.waiting === waiting && last.sessions === sessions) {
    return last.keys;
  }
  const found = listQuestionsOnTheWay({ entries, waiting }).map(
    ({ serverId, agentId, questionId }) => answerKey(serverId, agentId, questionId),
  );
  found.push(...listInOutgoingMessages(entries));
  for (const [serverId, session] of Object.entries(sessions)) {
    listQueued(serverId, session.agents, found);
    listQueued(serverId, session.agentDetails, found);
  }
  const keys = new Set(found);
  const isSame = keys.size === last.keys.size && found.every((key) => last.keys.has(key));
  last = { entries, waiting, sessions, keys: isSame ? last.keys : keys };
  return last.keys;
}

function subscribe(listener: () => void): () => void {
  const stops = [useOutboxStore.subscribe(listener), useSessionStore.subscribe(listener)];
  return () => stops.forEach((stop) => stop());
}

/**
 * The cards (`answerKey`) whose answers wait on this device for their host, left the message box
 * for it, or wait in the agent's queue. They are away until the agent has the answers, so nobody
 * answers twice, and back when he takes the message back. The set keeps its identity until a card
 * leaves or comes.
 */
export function useQuestionsOnTheWay(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, getQuestionsOnTheWay, getQuestionsOnTheWay);
}
