import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import {
  UploadedFileAttachmentSchema,
  type AgentSnapshotPayload,
  type CreateAgentRequestMessage,
  type InlineAttachmentRef,
} from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import { z } from "zod";
import { prepareImageAttachmentsForSend } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { remapImageRefsToUploadedAttachments } from "@/composer/attachments/inline-refs";
import { draftCreationKey } from "@/composer/draft/creation-key";
import { readValidatedJson } from "@/storage/validated-storage";

export interface WorkspaceDraftAgentRequest {
  workspaceId: string;
  config: AgentSessionConfig;
  text: string;
  clientMessageId: string;
  images?: AttachmentMetadata[];
  attachments?: CreateAgentRequestMessage["attachments"];
}

/** What the box does not hold of a draft's request: the prompt as sent, and the uploads' names. */
export const SentDraftSchema = z.object({
  prompt: z.string().optional(),
  /** Each picture as the host got it, by its id on this device. */
  uploads: z.array(z.tuple([z.string(), UploadedFileAttachmentSchema])),
});

/** The saved copy only serves a second send, so a device that refuses the write does not stop this one. */
export function warnUnsaved(error: unknown): void {
  console.warn("[DraftSend] Failed to save what a second send needs", error);
}

/** Only memory knows that words were dictated, so the same words go out again as they first did. */
export function promptAsSent(
  sent: string | undefined,
  typed: string | undefined,
): string | undefined {
  return sent && unwrapSpokenInput(sent) === typed ? sent : typed;
}

/**
 * The draft tab's request. An app killed before the chat was made sends the same one again, and
 * its creation key makes the host answer with the first chat. The key covers the whole request, so
 * the device keeps until then what a second send would make differently.
 */
export async function requestDraftTabAgent(
  client: DaemonClient,
  input: {
    draftId: string;
    request: Omit<
      Parameters<DaemonClient["createAgent"]>[0],
      "images" | "attachments" | "attachmentRefs" | "idempotencyKey"
    >;
    images?: AttachmentMetadata[];
    attachments: NonNullable<CreateAgentRequestMessage["attachments"]>;
    attachmentRefs?: InlineAttachmentRef[];
  },
): Promise<AgentSnapshotPayload> {
  const sentKey = `paseo-sent-draft:${input.draftId}`;
  const sent = await readValidatedJson(AsyncStorage, sentKey, SentDraftSchema).catch(() => null);
  const uploads = new Map(sent?.uploads);
  const imagePayload = await prepareImageAttachmentsForSend({
    client,
    images: input.images,
    uploads,
  });
  const prompt = promptAsSent(sent?.prompt, input.request.initialPrompt);
  // Saved before the request leaves: the app may be killed at any moment after that.
  if (uploads.size > 0 || (prompt && unwrapSpokenInput(prompt) !== null)) {
    const value = JSON.stringify({ prompt, uploads: [...uploads] });
    await AsyncStorage.setItem(sentKey, value).catch(warnUnsaved);
  }
  const mergedAttachments = [...input.attachments, ...(imagePayload.attachments ?? [])];
  const request = {
    ...input.request,
    initialPrompt: prompt,
    ...(imagePayload.images ? { images: imagePayload.images } : {}),
    ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
    attachmentRefs: remapImageRefsToUploadedAttachments(input.attachmentRefs, {
      uploadedCount: imagePayload.attachments?.length ?? 0,
      imageCount: input.images?.length ?? 0,
      attachmentOffset: input.attachments.length,
    }),
  };
  const agent = await client.createAgent({
    ...request,
    idempotencyKey: draftCreationKey(input.draftId, request),
  });
  await AsyncStorage.removeItem(sentKey).catch(warnUnsaved);
  return agent;
}

/**
 * Shared by the workspace draft tab and by the new-workspace screen when it finishes creation
 * after the user has already navigated away and no draft tab will ever mount.
 */
export async function requestWorkspaceDraftAgent(
  client: DaemonClient,
  request: WorkspaceDraftAgentRequest,
): Promise<AgentSnapshotPayload> {
  const imagePayload = await prepareImageAttachmentsForSend({ client, images: request.images });
  const mergedAttachments = [...(request.attachments ?? []), ...(imagePayload.attachments ?? [])];
  return await client.createAgent({
    config: request.config,
    workspaceId: request.workspaceId,
    clientMessageId: request.clientMessageId,
    ...(request.text ? { initialPrompt: request.text } : {}),
    ...(imagePayload.images ? { images: imagePayload.images } : {}),
    ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
  });
}
