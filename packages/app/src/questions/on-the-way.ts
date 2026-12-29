import { useMemo } from "react";
import { listQuestionsOnTheWay, useOutboxStore } from "@/composer/outbox/store";
import { answerKey } from "./answer-store";

type OutboxState = Parameters<typeof listQuestionsOnTheWay>[0];

const listOnTheWay = (state: OutboxState) =>
  listQuestionsOnTheWay(state).map(({ serverId, agentId, questionId }) =>
    answerKey(serverId, agentId, questionId),
  );

/** `useQuestionsOnTheWay`, as it is now. */
export function getQuestionsOnTheWay(): ReadonlySet<string> {
  return new Set(listOnTheWay(useOutboxStore.getState()));
}

/**
 * The cards (`answerKey`) whose answers wait on this device for their host. They are away until the
 * host has the answers, so nobody answers twice, and back when he cancels.
 */
export function useQuestionsOnTheWay(): ReadonlySet<string> {
  // A string, so the lists of cards render only when this set changes.
  const joined = useOutboxStore((state) => listOnTheWay(state).join("\n"));
  return useMemo(() => new Set(joined ? joined.split("\n") : []), [joined]);
}
