import type { AttachmentMetadata } from "@/attachments/types";
import type { MessageSubmissionWriter, SubmissionOptions } from "@/composer/actions";
import { useSessionStore } from "@/stores/session-store";
import { useSentMessageImagesStore } from "@/stores/sent-message-images-store";
import { useMarkupStore } from "@/markup/store";
import {
  appendSubmittedUserMessage,
  changeSubmittedUserMessageText,
  removeSubmittedUserMessage,
  type UserMessageItem,
} from "@/types/stream";

function recordSentMessageImages(serverId: string, agentId: string, message: UserMessageItem) {
  if (!message.clientMessageId || !message.images) return;
  const images = message.images.filter(
    (image): image is AttachmentMetadata => image.storageType !== "daemon-upload",
  );
  if (images.length === 0) return;
  useSentMessageImagesStore.getState().record({
    serverId,
    agentId,
    messageId: message.clientMessageId,
    images,
  });
  // A marked photo learns where it went, for the pin checklist and before / after.
  useMarkupStore.getState().markSent({
    serverId,
    agentId,
    at: message.timestamp.getTime(),
    imageIds: images.map((image) => image.id),
  });
}

/** Words of a chat that is not on screen wait to be committed. A message sent now comes after them. */
function commitWaitingRows(serverId: string, agentId: string) {
  useSessionStore.getState().sessions[serverId]?.viewedTimelineSync?.flushStreamAgent(agentId);
}

function forgetSentMessageImages(serverId: string, agentId: string, clientMessageId: string) {
  useSentMessageImagesStore.getState().remove({ serverId, agentId, messageId: clientMessageId });
}

function appendUntrackedSubmission(
  serverId: string,
  agentId: string,
  message: UserMessageItem,
  options?: SubmissionOptions,
) {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return;
  const tail = session.agentStreamTail.get(agentId) ?? [];
  const head = session.agentStreamHead.get(agentId) ?? [];
  useSessionStore.getState().setAgentStreamState(
    serverId,
    agentId,
    appendSubmittedUserMessage({
      tail,
      head,
      message,
      providerSwitch: options?.providerSwitch,
    }),
  );
}

function removeUntrackedSubmission(
  serverId: string,
  agentId: string,
  clientMessageId: string,
): void {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return;
  const tail = session.agentStreamTail.get(agentId) ?? [];
  const head = session.agentStreamHead.get(agentId) ?? [];
  useSessionStore
    .getState()
    .setAgentStreamState(
      serverId,
      agentId,
      removeSubmittedUserMessage({ tail, head, clientMessageId }),
    );
}

function changeText(
  serverId: string,
  agentId: string,
  clientMessageId: string,
  text: string,
): void {
  const session = useSessionStore.getState().sessions[serverId];
  if (!session) return;
  const tail = session.agentStreamTail.get(agentId) ?? [];
  const head = session.agentStreamHead.get(agentId) ?? [];
  useSessionStore
    .getState()
    .setAgentStreamState(
      serverId,
      agentId,
      changeSubmittedUserMessageText({ tail, head, clientMessageId, text }),
    );
}

function createUntrackedMessageSubmissionWriter(serverId: string): MessageSubmissionWriter {
  return {
    begin: (agentId, message, options) => {
      commitWaitingRows(serverId, agentId);
      recordSentMessageImages(serverId, agentId, message);
      appendUntrackedSubmission(serverId, agentId, message, options);
    },
    changeText: (agentId, clientMessageId, text) =>
      changeText(serverId, agentId, clientMessageId, text),
    accept: () => undefined,
    reject: (agentId, clientMessageId) => {
      forgetSentMessageImages(serverId, agentId, clientMessageId);
      removeUntrackedSubmission(serverId, agentId, clientMessageId);
      return "rejected";
    },
  };
}

export function createMessageSubmissionWriter(serverId: string): MessageSubmissionWriter {
  // Null until the host answers for the first time: he may send with the host away.
  const serverInfo = useSessionStore.getState().sessions[serverId]?.serverInfo;
  if (serverInfo && serverInfo.features?.canonicalSubmittedPrompts !== true) {
    // COMPAT(canonicalSubmittedPrompts): added in v0.2.6; remove the gate after 2027-01-31 once daemon floor >= v0.2.6.
    return createUntrackedMessageSubmissionWriter(serverId);
  }
  return {
    begin: (agentId, message, options) => {
      commitWaitingRows(serverId, agentId);
      recordSentMessageImages(serverId, agentId, message);
      useSessionStore.getState().beginAgentMessageSubmission(serverId, agentId, message, options);
    },
    changeText: (agentId, clientMessageId, text) =>
      changeText(serverId, agentId, clientMessageId, text),
    accept: (agentId, clientMessageId) =>
      useSessionStore.getState().acceptAgentMessageSubmission(serverId, agentId, clientMessageId),
    reject: (agentId, clientMessageId) => {
      forgetSentMessageImages(serverId, agentId, clientMessageId);
      return useSessionStore
        .getState()
        .rejectAgentMessageSubmission(serverId, agentId, clientMessageId);
    },
  };
}

export function handoffCreatedAgentMessageSubmission(
  serverId: string,
  agentId: string,
  message: UserMessageItem,
): boolean {
  recordSentMessageImages(serverId, agentId, message);
  return useSessionStore.getState().handoffCreatedAgentUserMessage(serverId, agentId, message);
}
