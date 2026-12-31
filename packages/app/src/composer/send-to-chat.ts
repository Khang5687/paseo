import { useShallow } from "zustand/shallow";
import type { ComposerAttachment } from "@/attachments/types";
import { getAppSettings, useAppSettings, type AppSettings } from "@/hooks/use-settings";
import { selectHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  selectAgentTurnPresentation,
  useSessionStore,
  type SessionStateWithoutStream,
} from "@/stores/session-store";
import {
  dispatchComposerAgentMessage,
  enqueueComposerAgentMessage,
  type ComposerSendOutcome,
} from "./actions";
import { resolveActiveSendBehavior, resolveSendAction, type SendBehavior } from "./input/state";
import { createComposerOutbox } from "./outbox";
import { createMessageSubmissionWriter } from "./submission/writer";

// Send outside a chat's message box: answers from question cards, Needs you, the project peek and
// the Board, and the Board's replies. A tap and a hold do what they do on the box's own Send.

export type SendPress = "tap" | "hold";

type SendSettings = Pick<AppSettings, "sendBehavior" | "alternateSendBehavior">;

interface ChatRef {
  serverId: string;
  agentId: string;
}

/** `queued`: it waits in the agent's queue. */
export type ChatSendOutcome = ComposerSendOutcome | "queued";

interface ChatSendActions {
  tap: SendBehavior;
  /** Null while no turn runs: a hold does what a tap does. */
  hold: SendBehavior | null;
}

interface SessionsState {
  sessions: Record<string, SessionStateWithoutStream>;
}

function hasPendingPermission(session: SessionStateWithoutStream | undefined, agentId: string) {
  for (const permission of session?.pendingPermissions.values() ?? []) {
    if (permission.agentId === agentId) return true;
  }
  return false;
}

/** What a tap and a hold on Send do in this chat now, by the user's own Send settings. */
export function resolveChatSendActions(
  state: SessionsState,
  { serverId, agentId }: ChatRef,
  settings: SendSettings,
  { carriesAnswers }: { carriesAnswers: boolean },
): ChatSendActions {
  const session = state.sessions[serverId];
  const canQueue =
    selectHostFeature(state, serverId, "agentMessageQueue") &&
    // An older host does not know which questions a queued message answers, so their cards would
    // stand there as if he had not answered.
    (!carriesAnswers || selectHostFeature(state, serverId, "questionQueued"));
  const rule = {
    defaultSendBehavior: resolveActiveSendBehavior(
      settings.sendBehavior,
      hasPendingPermission(session, agentId),
      canQueue,
    ),
    alternateSendBehavior: resolveActiveSendBehavior(
      settings.alternateSendBehavior,
      false,
      canQueue,
    ),
    isAgentRunning: selectAgentTurnPresentation(session, agentId).isActive,
    canQueue,
  };
  return {
    tap: resolveSendAction(rule.defaultSendBehavior, rule),
    hold: rule.isAgentRunning ? resolveSendAction(rule.alternateSendBehavior, rule) : null,
  };
}

/** The actions of the first chat that works, for what Send says to a screen reader; else null. */
export function useWorkingChatSendActions(chats: readonly ChatRef[]): ChatSendActions | null {
  const { settings } = useAppSettings();
  return useSessionStore(
    useShallow((state) => {
      for (const chat of chats) {
        const actions = resolveChatSendActions(state, chat, settings, { carriesAnswers: true });
        if (actions.hold) return actions;
      }
      return null;
    }),
  );
}

/**
 * Sends a chat one message from outside its message box. `questionIds`: the cards it answers.
 * Throws when the host did not take it.
 */
export async function sendToChat(input: {
  serverId: string;
  agentId: string;
  text: string;
  attachments: ComposerAttachment[];
  questionIds?: string[];
  press: SendPress;
}): Promise<ChatSendOutcome> {
  const { serverId, agentId, press } = input;
  const settings = await getAppSettings();
  const { tap, hold } = resolveChatSendActions(
    useSessionStore.getState(),
    { serverId, agentId },
    settings,
    { carriesAnswers: input.questionIds !== undefined },
  );
  const action = (press === "hold" && hold) || tap;
  const message = {
    client: getHostRuntimeStore().getClient(serverId),
    agentId,
    text: input.text,
    attachments: input.attachments,
    outbox: createComposerOutbox(serverId, agentId),
    ...(input.questionIds ? { questionIds: input.questionIds } : {}),
  };
  if (action === "queue") {
    return (await enqueueComposerAgentMessage(message)) === null ? "waiting" : "queued";
  }
  return await dispatchComposerAgentMessage({
    ...message,
    submission: createMessageSubmissionWriter(serverId),
    activeTurnBehavior: action,
  });
}
