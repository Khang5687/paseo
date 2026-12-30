import type { TFunction } from "i18next";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import { agentComposer } from "@/composer/agent-composer";
import {
  appendMarkedPhoto,
  appendNoteList,
  dispatchComposerAgentMessage,
  type ComposerSendOutcome,
} from "@/composer/actions";
import { inlineRefLabels } from "@/composer/attachments/inline-refs";
import { numberedListText } from "@/composer/photo-editor/model";
import type { PhotoEditResult } from "@/composer/photo-editor/types";
import { createComposerOutbox } from "@/composer/outbox";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";

interface Chat {
  serverId: string;
  agentId: string;
}

/**
 * Sends a picture marked on the control board's pad straight to the agent: the picture, its
 * close-ups and the "1: note" list. Sending records it like a composer send, so the checklist and
 * before and after work for it too.
 */
export async function sendMarkedPicture(
  chat: Chat,
  result: PhotoEditResult,
  activeTurnBehavior: ActiveTurnBehavior,
): Promise<ComposerSendOutcome> {
  return await dispatchComposerAgentMessage({
    client: getHostRuntimeStore().getClient(chat.serverId),
    agentId: chat.agentId,
    text: numberedListText(result.numbered),
    attachments: [result.photo, ...result.closeUps].map((metadata) => ({
      kind: "image" as const,
      metadata,
    })),
    submission: createMessageSubmissionWriter(chat.serverId),
    outbox: createComposerOutbox(chat.serverId, chat.agentId),
    activeTurnBehavior,
  });
}

/**
 * Puts a picture marked outside the composer at the end of the chat's message box, with its
 * "1: note" list after the text. Nothing is sent. Works whether or not the chat is on screen.
 */
export async function putInMessageBox(
  chat: Chat,
  result: PhotoEditResult,
  t: TFunction,
): Promise<void> {
  const draftKey = buildDraftStoreKey(chat);
  const store = useDraftStore.getState();
  // A saved draft in an older format is read in first, so the box keeps what it had.
  await store.hydrateDraftInput({ draftKey });
  // Typing reaches the draft store a frame late; take what is in the box right now.
  store.flushDraftText(draftKey);
  const composer = agentComposer(chat.serverId, chat.agentId);
  const { attachments, photoIndex } = appendMarkedPhoto({
    attachments: composer.getState().attachments,
    photo: result.photo,
    closeUps: result.closeUps,
  });
  composer.changeAttachments(() => attachments);
  if (result.numbered.length === 0) return;
  const imageCount = attachments.filter((attachment) => attachment.kind === "image").length;
  const label = inlineRefLabels(attachments).get(photoIndex);
  const heading =
    imageCount > result.closeUps.length + 1 && label
      ? t("composer.photoEditor.title", { number: label.replace(/^\S+ #/, "") })
      : null;
  composer.setPrompt(
    appendNoteList(composer.getState().prompt, {
      list: numberedListText(result.numbered),
      heading,
    }),
  );
}
