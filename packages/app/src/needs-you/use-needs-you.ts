import { useCallback, useMemo, useState } from "react";
import equal from "fast-deep-equal";
import { useShallow } from "zustand/shallow";
import { useStoreWithEqualityFn } from "zustand/traditional";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { listWorkingChats, type WorkingChat } from "@/control-board/model";
import { usePluginNeedsYouCount } from "@/plugins/needs-you-items";
import { hasUnsentAnswer } from "@/questions/answer-message";
import { answerKey, useQuestionAnswerStore } from "@/questions/answer-store";
import { useQuestionsOnTheWay } from "@/questions/on-the-way";
import {
  useHostRegistryLoaded,
  useHostRuntimeConnectionStatuses,
  useHosts,
  useHostsOnFirstConnection,
} from "@/runtime/host-runtime";
import { useSessionStore, type SessionState } from "@/stores/session-store";
import {
  chatListState,
  countNeedsYouChats,
  holdPlaces,
  listHeldQuestionChats,
  listNeedsYouChats,
  listOwnerTodos,
  withoutAnswersOnTheWay,
  type ChatPlaces,
  type HeldQuestionsChat,
  type NeedsYouChat,
  type OwnerTodoRow,
} from "./model";
import { useAnswerFor } from "./send-every-chat";

interface HostSessions {
  sessions: Record<string, SessionState>;
}

const selectHeldQuestionChats = ({ sessions }: HostSessions) => listHeldQuestionChats(sessions);
const selectOwnerTodos = ({ sessions }: HostSessions) => listOwnerTodos(sessions);
const selectWorkingChats = ({ sessions }: HostSessions) => listWorkingChats(sessions);

/** The rail's Needs you number: waiting chats on every host, plus what plugins count. */
export function useNeedsYouCount(): number {
  const onTheWay = useQuestionsOnTheWay();
  const chats = useSessionStore((state) =>
    onTheWay.size === 0
      ? countNeedsYouChats(state.sessions)
      : withoutAnswersOnTheWay(listNeedsYouChats(state.sessions), onTheWay).length,
  );
  return chats + usePluginNeedsYouCount();
}

/**
 * Every waiting chat, oldest first. The list keeps its identity until a waiting chat changes, so
 * a chat streaming beside the Watch column does not render it.
 */
export function useNeedsYouChats(): NeedsYouChat[] {
  const onTheWay = useQuestionsOnTheWay();
  const select = useCallback(
    ({ sessions }: HostSessions) => withoutAnswersOnTheWay(listNeedsYouChats(sessions), onTheWay),
    [onTheWay],
  );
  return useStoreWithEqualityFn(useSessionStore, select, equal);
}

/**
 * The waiting chats for a page he answers on: a chat whose card he is busy with stays listed when
 * its agent goes back to work, and stays where it is.
 */
export function useAnswerableChats(): NeedsYouChat[] {
  const answerFor = useAnswerFor();
  const focusedCard = useQuestionAnswerStore((state) => state.focusedCard);
  const isInHand = useCallback(
    (serverId: string, agentId: string, question: AgentOpenQuestion) =>
      focusedCard === answerKey(serverId, agentId, question.id) ||
      hasUnsentAnswer(answerFor(serverId, agentId, question)),
    [answerFor, focusedCard],
  );
  const onTheWay = useQuestionsOnTheWay();
  const select = useCallback(
    ({ sessions }: HostSessions) =>
      withoutAnswersOnTheWay(listNeedsYouChats(sessions, isInHand), onTheWay),
    [isInHand, onTheWay],
  );
  const chats = useStoreWithEqualityFn(useSessionStore, select, equal);
  const [keepPlaces] = useState(createPlaceKeeper);
  return useMemo(() => keepPlaces(chats), [chats, keepPlaces]);
}

function createPlaceKeeper() {
  let places: ChatPlaces = new Map();
  return (chats: readonly NeedsYouChat[]) => {
    const held = holdPlaces(chats, places);
    places = held.places;
    return held.chats;
  };
}

/** Whether every host's chats are here, for the page's empty state. */
export function useChatListState() {
  const hosts = useHosts();
  const hostListLoaded = useHostRegistryLoaded();
  const serverIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const statuses = useHostRuntimeConnectionStatuses(serverIds);
  const connectingFirst = useHostsOnFirstConnection(serverIds);
  const listed = useSessionStore(
    useShallow((state) =>
      serverIds.filter((serverId) => state.sessions[serverId]?.hasHydratedWorkspaces),
    ),
  );
  return useMemo(
    () =>
      chatListState(
        hosts.map(({ serverId, label }) => ({
          label,
          status: statuses.get(serverId) ?? "connecting",
          connectingFirst: connectingFirst.has(serverId),
          listed: listed.includes(serverId),
        })),
        hostListLoaded,
      ),
    [connectingFirst, hostListLoaded, hosts, listed, statuses],
  );
}

/** Chats whose agents hold questions for later; the page's gray lines. */
export function useHeldQuestionChats(): HeldQuestionsChat[] {
  return useStoreWithEqualityFn(useSessionStore, selectHeldQuestionChats, equal);
}

/** The owner's to-dos from every chat; the page's "Your to-dos" part. */
export function useOwnerTodos(): OwnerTodoRow[] {
  return useStoreWithEqualityFn(useSessionStore, selectOwnerTodos, equal);
}

/** Every chat at work, on every host. */
export function useWorkingChats(): WorkingChat[] {
  return useStoreWithEqualityFn(useSessionStore, selectWorkingChats, equal);
}
