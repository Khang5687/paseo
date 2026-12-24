import type { ComposerAttachment } from "@/attachments/types";
import type { ImageAttachment } from "@/composer/types";
import {
  isWorkspaceAttachment,
  workspaceAttachmentToSubmitAttachment,
} from "@/attachments/workspace-attachment-utils";
import type { AgentAttachment, InlineAttachmentRef } from "@getpaseo/protocol/messages";
import { inlineRefLabels } from "@/composer/attachments/inline-refs";
import {
  buildForgeAttachmentFromSearchItem,
  buildLegacyGitHubAttachmentFromSearchItem,
} from "@/utils/review-attachments";
import { workspaceFileAttachmentToAgentAttachment } from "@/attachments/workspace-file";
import { pluginResourceAttachmentToAgentAttachment } from "@/plugins/attachments";

export type ComposerAttachmentSubmitFormat = "forge" | "legacy-github";

interface SplitComposerAttachmentsOptions {
  format?: ComposerAttachmentSubmitFormat;
}

export function resolveComposerAttachmentSubmitFormat(input: {
  supportsForgeAttachments?: boolean;
}): ComposerAttachmentSubmitFormat {
  // COMPAT(githubAttachmentKinds): emit legacy GitHub attachments for daemons
  // predating forge-neutral attachments. Remove after 2027-01-17 once the
  // supported daemon floor is >= v0.2.0.
  return input.supportsForgeAttachments === false ? "legacy-github" : "forge";
}

export function splitComposerAttachmentsForSubmit(
  attachments: ComposerAttachment[],
  options: SplitComposerAttachmentsOptions = {},
): {
  images: ImageAttachment[];
  attachments: AgentAttachment[];
  attachmentRefs: InlineAttachmentRef[];
} {
  const images: ImageAttachment[] = [];
  const agentAttachments: AgentAttachment[] = [];
  const attachmentRefs: InlineAttachmentRef[] = [];
  const labels = inlineRefLabels(attachments);
  // COMPAT(githubAttachmentKinds): emit legacy GitHub attachments for daemons
  // predating forge-neutral attachments. Remove after 2027-01-17 once the
  // supported daemon floor is >= v0.2.0.
  const buildSearchAttachment =
    options.format === "legacy-github"
      ? buildLegacyGitHubAttachmentFromSearchItem
      : buildForgeAttachmentFromSearchItem;

  for (const [index, attachment] of attachments.entries()) {
    if (attachment.kind === "image") {
      attachmentRefs.push({ label: labels.get(index)!, imageIndex: images.length });
      images.push(attachment.metadata);
      continue;
    }

    if (attachment.kind === "file") {
      attachmentRefs.push({ label: labels.get(index)!, attachmentIndex: agentAttachments.length });
      agentAttachments.push(attachment.attachment);
      continue;
    }

    if (attachment.kind === "agent_attachment") {
      const label = labels.get(index);
      if (label) attachmentRefs.push({ label, attachmentIndex: agentAttachments.length });
      agentAttachments.push(attachment.attachment);
      continue;
    }

    if (attachment.kind === "workspace_file") {
      agentAttachments.push(workspaceFileAttachmentToAgentAttachment(attachment));
      continue;
    }

    if (attachment.kind === "plugin_resource") {
      agentAttachments.push(pluginResourceAttachmentToAgentAttachment(attachment));
      continue;
    }

    if (isWorkspaceAttachment(attachment)) {
      if (attachment.kind === "browser_element" && attachment.attachment.screenshot) {
        images.push(attachment.attachment.screenshot);
      }
      const workspaceAttachment = workspaceAttachmentToSubmitAttachment(attachment);
      if (workspaceAttachment) {
        agentAttachments.push(workspaceAttachment);
      }
      continue;
    }

    const reviewAttachment = buildSearchAttachment(attachment.item);
    if (reviewAttachment) {
      agentAttachments.push(reviewAttachment);
    }
  }

  return {
    images,
    attachments: agentAttachments,
    attachmentRefs,
  };
}

/**
 * Marks the pictures of an outgoing message with the "Send original size" switch. Clears the mark
 * when the switch is off, since a failed send puts the marked pictures back in the composer.
 */
export function applySendOriginalToImages(
  attachments: ComposerAttachment[],
  sendOriginal: boolean,
): ComposerAttachment[] {
  return attachments.map((attachment) => {
    if (attachment.kind !== "image") return attachment;
    if (sendOriginal) {
      return { kind: "image", metadata: { ...attachment.metadata, sendOriginal: true } };
    }
    if (attachment.metadata.sendOriginal === undefined) return attachment;
    const { sendOriginal: _cleared, ...metadata } = attachment.metadata;
    return { kind: "image", metadata };
  });
}
