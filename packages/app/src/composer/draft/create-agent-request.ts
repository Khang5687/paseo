import AsyncStorage from "@react-native-async-storage/async-storage";
import type { AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import {
  UploadedFileAttachmentSchema,
  type AgentSnapshotPayload,
  type CreateAgentRequestMessage,
  type InlineAttachmentRef,
} from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { z } from "zod";
import { prepareImageAttachmentsForSend } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { remapImageRefsToUploadedAttachments } from "@/composer/attachments/inline-refs";
import { draftCreationKey } from "@/composer/draft/creation-key";

export interface WorkspaceDraftAgentRequest {
  workspaceId: string;
  config: AgentSessionConfig;
  text: string;
  clientMessageId: string;
  images?: AttachmentMetadata[];
  attachments?: CreateAgentRequestMessage["attachments"];
}

/** A draft's pictures as the host got them, each by its id on this device. */
const DraftUploadsSchema = z.array(z.tuple([z.string(), UploadedFileAttachmentSchema]));

/**
 * The draft tab's request. An app killed before the chat was made sends the same one again, and
 * its creation key makes the host answer with the first chat. The key covers the whole request, so
 * the device keeps the names of the uploaded pictures until then: new uploads would make a new one.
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
  const uploadsKey = `paseo-draft-uploads:${input.draftId}`;
  const saved = await AsyncStorage.getItem(uploadsKey);
  const uploads = new Map(saved ? DraftUploadsSchema.parse(JSON.parse(saved)) : []);
  const imagePayload = await prepareImageAttachmentsForSend({
    client,
    images: input.images,
    uploads,
  });
  // Saved before the request leaves: the app may be killed at any moment after that.
  if (uploads.size > 0) await AsyncStorage.setItem(uploadsKey, JSON.stringify([...uploads]));
  const mergedAttachments = [...input.attachments, ...(imagePayload.attachments ?? [])];
  const request = {
    ...input.request,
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
  await AsyncStorage.removeItem(uploadsKey);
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
