import { unwrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import type {
  AgentAttachment,
  InlineAttachmentRef,
  FirstAgentContext,
  UploadedFileAttachment,
  UploadedImage,
} from "@getpaseo/protocol/messages";
import type { UserMessageAttachmentFile } from "@getpaseo/protocol/agent-types";
import { renderPromptAttachmentAsText } from "@getpaseo/protocol/prompt-attachment-text";
import type { Logger } from "pino";
import { readUploadedImageFile } from "../file-upload/index.js";
import { saveInlineImages } from "./prompt-image-files.js";
import type { AgentPromptContentBlock, AgentPromptInput } from "./agent-sdk-types.js";
import { sniffRasterMimeType } from "./image-dimensions.js";
import { preprocessImages } from "./preprocess-image.js";

export { renderPromptAttachmentAsText };

export interface ResolvedAgentPrompt {
  prompt: AgentPromptInput;
  uploadedImages: UploadedImage[];
  /** The uploaded images the client sent, without the files just saved from inline images. */
  clientUploadedImages: UploadedImage[];
  /** What a queued message saves: inline images as uploaded files, then the sent attachments. */
  attachments: AgentAttachment[];
  /** Fork: the request's inline labels re-pointed at `attachments`, for a queued message. */
  attachmentRefs?: InlineAttachmentRef[];
}

export function buildAgentPrompt(
  text: string,
  images?: Array<{ data: string; mimeType: string }>,
  attachments?: AgentAttachment[],
  attachmentRefs?: InlineAttachmentRef[],
  // Where the daemon saved each image (see saveInlineImages), in image order.
  imagePaths?: readonly string[],
): AgentPromptInput {
  const normalized = text.trim();
  const hasImages = (images?.length ?? 0) > 0;
  const hasAttachments = (attachments?.length ?? 0) > 0;
  if (!hasImages && !hasAttachments) {
    return normalized;
  }

  const imageLabels = new Map<number, string>();
  const attachmentLabels = new Map<number, string>();
  for (const ref of attachmentRefs ?? []) {
    if (ref.imageIndex !== undefined && images?.[ref.imageIndex]) {
      imageLabels.set(ref.imageIndex, ref.label);
    } else if (ref.attachmentIndex !== undefined && attachments?.[ref.attachmentIndex]) {
      attachmentLabels.set(ref.attachmentIndex, ref.label);
    }
  }

  const chatHistoryAttachments: AgentAttachment[] = [];
  const otherAttachments: AgentPromptContentBlock[] = [];
  (attachments ?? []).forEach((attachment, index) => {
    if (attachment.type === "text" && attachment.contextKind === "chat_history") {
      chatHistoryAttachments.push(attachment);
      return;
    }
    const label = attachmentLabels.get(index);
    if (label === undefined) {
      otherAttachments.push(attachment);
    } else if (attachment.type === "uploaded_file") {
      otherAttachments.push(inlineRefNote(`[${label}]: ${attachment.path}`));
    } else {
      otherAttachments.push(inlineRefNote(`[${label}]:`), attachment);
    }
  });

  const blocks: AgentPromptContentBlock[] = [...chatHistoryAttachments];
  if (normalized.length > 0) {
    const placeholders = [...imageLabels.values(), ...attachmentLabels.values()]
      .map((label) => `[${label}]`)
      .filter((placeholder) => normalized.includes(placeholder));
    blocks.push(
      placeholders.length > 0
        ? { type: "text", text: normalized, placeholders }
        : { type: "text", text: normalized },
    );
  }
  (images ?? []).forEach((image, index) => {
    const path = imagePaths?.[index];
    const label =
      imageLabels.get(index) ?? (path === undefined ? undefined : `Image #${index + 1}`);
    if (label !== undefined) blocks.push(inlineRefNote(`[${label}]:${path ? ` ${path}` : ""}`));
    blocks.push({
      type: "image",
      data: image.data,
      mimeType: image.mimeType,
    });
  });
  blocks.push(...otherAttachments);
  return blocks;
}

// Labels ride as text attachments: every adapter already renders them in prompt order, and the
// mimeType keeps them out of the submitted user message text (see submittedPromptText).
function inlineRefNote(text: string): AgentAttachment {
  return { type: "text", mimeType: "text/plain", text };
}

// The notes buildAgentPrompt adds: `[Image #1]: <absolute path>` (older history: `[Image #1]:`
// alone), `[File #2]: <absolute path>`.
const INLINE_REF_NOTE_LINE = /^\[((?:Image|File) #\d+)\]:(?: ((?:\/|[A-Za-z]:[\\/]).*))?$/;

function parseInlineRefNote(line: string): { file: UserMessageAttachmentFile | null } | null {
  const match = INLINE_REF_NOTE_LINE.exec(line.trim());
  if (!match) return null;
  const label = match[1] ?? "";
  const path = match[2];
  if (path === undefined) return label.startsWith("File ") ? null : { file: null };
  return { file: { label, path } };
}

/**
 * Provider history replays a user turn as all of its text, including the label notes the user
 * never typed. Split those lines off, so the replayed message matches what was sent, and keep the
 * paths they name: they are how a replayed message finds its images again.
 */
export function splitInlineRefNotes(text: string): {
  text: string;
  files: UserMessageAttachmentFile[];
} {
  const lines = text.split("\n");
  const kept: string[] = [];
  const files: UserMessageAttachmentFile[] = [];
  for (const line of lines) {
    const note = parseInlineRefNote(line);
    if (!note) kept.push(line);
    else if (note.file) files.push(note.file);
  }
  if (kept.length === lines.length) return { text, files };
  return {
    text: kept
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    files,
  };
}

function isUploadedImageAttachment(
  attachment: AgentAttachment,
): attachment is UploadedFileAttachment & { role: "image" } {
  return attachment.type === "uploaded_file" && attachment.role === "image";
}

export function carriesPictures(input: {
  images?: readonly unknown[];
  attachments?: readonly AgentAttachment[];
}): boolean {
  return Boolean(input.images?.length || input.attachments?.some(isUploadedImageAttachment));
}

/**
 * The prompt for a request. Pasted base64 images are saved as uploaded files first (see
 * saveInlineImages), so history records name a file instead of its bytes. Every uploaded image
 * attachment (`role: "image"`) then becomes a native image block, and `attachmentRefs` label
 * images and attachments in the notes.
 */
export async function resolveAgentPrompt(input: {
  paseoHome?: string;
  text: string;
  images?: Array<{ data: string; mimeType: string }>;
  attachments?: AgentAttachment[];
  attachmentRefs?: InlineAttachmentRef[];
  logger?: Logger;
}): Promise<ResolvedAgentPrompt> {
  const inlineImages = input.images ?? [];
  if (inlineImages.length > 0 && !input.paseoHome) {
    throw new Error("paseoHome is required to save inline images.");
  }
  const savedInlineImages =
    (input.paseoHome
      ? await saveInlineImages(input.paseoHome, inlineImages, input.attachmentRefs)
      : undefined) ?? [];
  const attachments = [...savedInlineImages, ...(input.attachments ?? [])];
  // The saved images lead `attachments`: a ref to a pasted image or a sent attachment moves with it.
  const queuedRefs = input.attachmentRefs?.map((ref): InlineAttachmentRef => {
    if (ref.imageIndex !== undefined) return { label: ref.label, attachmentIndex: ref.imageIndex };
    if (ref.attachmentIndex !== undefined) {
      return { label: ref.label, attachmentIndex: ref.attachmentIndex + savedInlineImages.length };
    }
    return ref;
  });

  // Refs index the request's own arrays; moving an attachment out shifts them.
  const resolvedImages: Array<{ data: string; mimeType: string }> = [];
  const imagePaths: string[] = [];
  const uploadedImages: UploadedImage[] = [];
  const imageIndexByAttachment = new Map<number, number>();
  const attachmentIndexByOriginal = new Map<number, number>();
  const remainingAttachments: AgentAttachment[] = [];
  for (const [originalIndex, attachment] of attachments.entries()) {
    if (!isUploadedImageAttachment(attachment)) {
      attachmentIndexByOriginal.set(originalIndex, remainingAttachments.length);
      remainingAttachments.push(attachment);
      continue;
    }
    if (!input.paseoHome) {
      throw new Error("paseoHome is required to resolve uploaded image attachments.");
    }
    const uploadedImage: UploadedImage = {
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.size,
      path: attachment.path,
    };
    const file = await readUploadedImageFile({ paseoHome: input.paseoHome, uploadedImage });
    const storedMimeType = sniffRasterMimeType(file.bytes) ?? attachment.mimeType;
    imageIndexByAttachment.set(originalIndex, resolvedImages.length);
    imagePaths[resolvedImages.length] = file.resolvedPath;
    resolvedImages.push({
      data: file.bytes.toString("base64"),
      mimeType: storedMimeType,
    });
    uploadedImages.push({
      ...uploadedImage,
      mimeType: storedMimeType,
      size: file.size,
      path: file.resolvedPath,
    });
  }

  const promptRefs = queuedRefs?.flatMap((ref): InlineAttachmentRef[] => {
    if (ref.attachmentIndex === undefined) return [ref];
    const imageIndex = imageIndexByAttachment.get(ref.attachmentIndex);
    if (imageIndex !== undefined) return [{ label: ref.label, imageIndex }];
    const attachmentIndex = attachmentIndexByOriginal.get(ref.attachmentIndex);
    return attachmentIndex === undefined ? [] : [{ label: ref.label, attachmentIndex }];
  });

  const processedImages =
    resolvedImages.length > 0
      ? ((await preprocessImages({ images: resolvedImages, logger: input.logger })) ?? [])
      : [];

  const savedInlineImageIds = new Set(savedInlineImages.map((image) => image.id));
  return {
    prompt: buildAgentPrompt(
      input.text,
      processedImages,
      remainingAttachments,
      promptRefs,
      imagePaths.length > 0 ? imagePaths : undefined,
    ),
    uploadedImages,
    clientUploadedImages: uploadedImages.filter((image) => !savedInlineImageIds.has(image.id)),
    attachments,
    ...(queuedRefs ? { attachmentRefs: queuedRefs } : {}),
  };
}

export type WorkspaceNamingContext = FirstAgentContext & { imageCount?: number };

export function buildAgentBranchNameSeed(
  firstAgentContext:
    | { prompt?: string; imageCount?: number; attachments?: readonly AgentAttachment[] }
    | undefined,
): string | undefined {
  if (!firstAgentContext) {
    return undefined;
  }
  const parts: string[] = [];
  // A dictated first message names the branch by its words, not by the spoken-input tag.
  const rawPrompt = firstAgentContext.prompt;
  const prompt = rawPrompt ? (unwrapSpokenInput(rawPrompt) ?? rawPrompt).trim() : undefined;
  if (prompt) {
    parts.push(["<user-prompt>", prompt, "</user-prompt>"].join("\n"));
  }
  const renderedAttachments: string[] = [];
  const { imageCount } = firstAgentContext;
  if (imageCount) {
    renderedAttachments.push(
      imageCount === 1 ? "1 image attachment" : String(imageCount) + " image attachments",
    );
  }
  for (const attachment of firstAgentContext.attachments ?? []) {
    const rendered = renderPromptAttachmentAsText(attachment).trim();
    if (rendered) {
      renderedAttachments.push(rendered);
    }
  }
  if (renderedAttachments.length > 0) {
    parts.push(["<attachments>", renderedAttachments.join("\n\n"), "</attachments>"].join("\n"));
  }
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}
