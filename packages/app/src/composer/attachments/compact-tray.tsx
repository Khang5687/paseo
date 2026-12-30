import { useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import {
  getAgentAttachmentPillContent,
  getFilePillContent,
  getForgeItemPillContent,
  getForgeItemReference,
  getWorkspaceFilePillContent,
  type AttachmentPillContent,
} from "@/attachments/attachment-pill-content";
import { useDaemonUploadedImages } from "@/attachments/use-daemon-uploaded-image";
import { CompactAttachments, type AttachmentEntry } from "@/components/compact-attachments";
import {
  contentEntry,
  fileKind,
  imageEntry,
  type AttachmentEntryActions,
} from "@/components/compact-attachments/entries";
import { composerWorkspaceAttachment } from "@/composer/attachments/workspace";
import { canEditPhoto } from "@/composer/photo-editor/can-edit";
import { getWorkspaceFileAttachmentKey } from "@/attachments/workspace-file";
import { getAttachmentKey } from "@/composer/attachments/workspace-cleanup";
import { getPluginResourcePillContent } from "@/plugins/attachments/pill";
import { useInstalledPlugins } from "@/plugins/registry";
import type { InstalledPlugin } from "@/plugins/types";
import { useHostRuntimeClient } from "@/runtime/host-runtime";

export interface ComposerPendingFile {
  id: number;
  fileName: string;
}

export interface ComposerAttachmentLabels {
  openImage: string;
  removeImage: string;
  removeFile: string;
  openGithub: (kind: string, numberLabel: string) => string;
  removeGithub: (kind: string, numberLabel: string) => string;
}

interface ComposerCompactAttachmentsProps {
  serverId: string;
  attachments: readonly ComposerAttachment[];
  /**
   * Fork: the `[Image #N]` / `[File #N]` label of each inline-referenced attachment, by index, so
   * its chip names the token the draft text carries. Null where the host takes no inline refs.
   */
  refLabels: ReadonlyMap<number, string> | null;
  pendingFiles: readonly ComposerPendingFile[];
  /** The glyph a file shows while it uploads. */
  pendingIcon: ReactElement;
  isComposerLocked: boolean;
  onOpen: (attachment: ComposerAttachment) => void;
  onRemove: (index: number) => void;
  labels: ComposerAttachmentLabels;
}

/** The composer's draft attachments on a phone: see `CompactAttachments`. */
export function ComposerCompactAttachments(props: ComposerCompactAttachmentsProps) {
  const entries = useComposerAttachmentEntries(props);
  return (
    <View testID="composer-attachment-tray">
      <CompactAttachments
        entries={entries}
        disabled={props.isComposerLocked}
        listPlacement="top-start"
      />
    </View>
  );
}

type UploadedImageWire = Extract<AgentAttachment, { type: "uploaded_file" }>;

/** An image taken back from a queued message, which the host still holds. */
function restoredUploadedImage(attachment: ComposerAttachment): UploadedImageWire | null {
  if (attachment.kind !== "agent_attachment") return null;
  const wire = attachment.attachment;
  return wire.type === "uploaded_file" && wire.role === "image" ? wire : null;
}

function useComposerAttachmentEntries({
  serverId,
  attachments,
  refLabels,
  pendingFiles,
  pendingIcon,
  onOpen,
  onRemove,
  labels,
}: ComposerCompactAttachmentsProps): AttachmentEntry[] {
  const { t } = useTranslation();
  const plugins = useInstalledPlugins();
  const client = useHostRuntimeClient(serverId);
  const restoredUploads = useMemo(
    () => attachments.flatMap((attachment) => restoredUploadedImage(attachment) ?? []),
    [attachments],
  );
  const restoredImages = useMemo(
    () =>
      restoredUploads.map((upload) => ({
        id: upload.id,
        fileName: upload.fileName,
        mimeType: upload.mimeType,
        size: upload.size,
        path: upload.path,
        storageType: "daemon-upload" as const,
      })),
    [restoredUploads],
  );
  const restoredMetadata = useDaemonUploadedImages({ images: restoredImages, client, serverId });

  return useMemo(() => {
    const downloaded = new Map(
      restoredUploads.map((upload, i) => [upload.id, restoredMetadata[i]]),
    );
    const drafts = attachments.map((attachment, index) => {
      const upload = restoredUploadedImage(attachment);
      return describeComposerAttachment({
        serverId,
        attachment,
        downloadedImage: upload ? (downloaded.get(upload.id) ?? null) : null,
        plugins,
        labels,
        t,
        index,
        refLabel: refLabels?.get(index) ?? null,
        open: () => onOpen(attachment),
        remove: () => onRemove(index),
      });
    });
    const uploading = pendingFiles.map(
      (file): AttachmentEntry => ({
        key: `pending:${file.id}`,
        lead: { type: "icon", icon: pendingIcon },
        title: file.fileName,
        type: "",
        kind: fileKind(file.fileName),
        open: null,
        openLabel: file.fileName,
        onRemove: null,
        removeLabel: "",
        testID: "composer-pending-file-attachment",
      }),
    );
    // A sent message lists its images before its other attachments, so a draft does too.
    const isImage = (entry: AttachmentEntry) => entry.kind.type === "image";
    return [...drafts.filter(isImage), ...drafts.filter((entry) => !isImage(entry)), ...uploading];
  }, [
    attachments,
    labels,
    onOpen,
    onRemove,
    pendingFiles,
    pendingIcon,
    plugins,
    refLabels,
    restoredMetadata,
    restoredUploads,
    serverId,
    t,
  ]);
}

interface DescribeComposerAttachmentInput {
  serverId: string;
  attachment: ComposerAttachment;
  /** The host's copy of a restored image, once downloaded. */
  downloadedImage: AttachmentMetadata | null;
  plugins: readonly InstalledPlugin[];
  labels: ComposerAttachmentLabels;
  t: TFunction;
  index: number;
  /** "Image #1": the inline token naming this attachment, if it has one. */
  refLabel: string | null;
  open: () => void;
  remove: () => void;
}

/** "#1 · PNG": the token's number ahead of the type, so the chip matches the draft text. */
function withRefNumber(type: string, refLabel: string | null): string {
  const refNumber = refLabel?.replace(/^\S+ /, "");
  if (!refNumber) return type;
  return type ? `${refNumber} · ${type}` : refNumber;
}

function describeComposerAttachment(input: DescribeComposerAttachmentInput): AttachmentEntry {
  const {
    serverId,
    attachment,
    downloadedImage,
    plugins,
    labels,
    t,
    index,
    refLabel,
    open,
    remove,
  } = input;
  const call = { type: "call", run: open } as const;

  if (attachment.kind === "image") {
    const { metadata } = attachment;
    const entry = imageEntry({
      key: `image:${metadata.id}`,
      metadata,
      fileName: metadata.fileName,
      mimeType: metadata.mimeType,
      untitled: t("composer.attachments.untitledImage"),
      open: canEditPhoto(metadata)
        ? { type: "call", run: open, opensModal: true }
        : { type: "image", metadata },
      openLabel: labels.openImage,
      onRemove: remove,
      removeLabel: labels.removeImage,
      testID: "composer-image-attachment-pill",
    });
    return { ...entry, type: withRefNumber(entry.type, refLabel) };
  }
  if (attachment.kind === "file") {
    const content = getFilePillContent(attachment.attachment.fileName, t);
    return contentEntry({
      key: `file:${attachment.attachment.id}`,
      content: { ...content, subtitle: withRefNumber(content.subtitle, refLabel) },
      kind: fileKind(content.title, content.subtitle),
      open: null,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: labels.removeFile,
      testID: "composer-file-attachment-pill",
    });
  }
  if (attachment.kind === "workspace_file") {
    const content = getWorkspaceFilePillContent(attachment);
    const kind = fileKind(content.title);
    const key = `workspace-file:${getWorkspaceFileAttachmentKey(attachment)}`;
    return contentEntry({
      key,
      content,
      // The path is for the list; beside the name a chip shows only what kind of file it is.
      type: kind.type === "file" ? kind.fileType : "",
      kind,
      open: null,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: labels.removeFile,
      testID: "composer-workspace-file-attachment-pill",
    });
  }
  if (composerWorkspaceAttachment.is(attachment)) {
    const { content, openLabel, removeLabel, testID } = composerWorkspaceAttachment.describe(
      attachment,
      t,
    );
    return contentEntry({
      key: `workspace:${getAttachmentKey(attachment)}`,
      content,
      open: call,
      openLabel,
      onRemove: remove,
      removeLabel,
      testID,
    });
  }
  if (attachment.kind === "agent_attachment") {
    const wire = attachment.attachment;
    if (restoredUploadedImage(attachment)) {
      const upload = wire as UploadedImageWire;
      const entry = imageEntry({
        key: `restored:${upload.id}`,
        metadata: downloadedImage,
        fileName: upload.fileName,
        mimeType: upload.mimeType,
        untitled: t("composer.attachments.untitledImage"),
        open: downloadedImage ? { type: "image", metadata: downloadedImage } : null,
        openLabel: labels.openImage,
        onRemove: remove,
        removeLabel: labels.removeImage,
        testID: "composer-image-attachment-pill",
      });
      return { ...entry, type: withRefNumber(entry.type, refLabel) };
    }
    const content = getAgentAttachmentPillContent(wire, t);
    return contentEntry({
      key: `restored:${wire.type}:${index}`,
      content,
      open: call,
      openLabel: content.title,
      onRemove: remove,
      removeLabel: t("composer.attachments.removeAttachment"),
      testID: "composer-restored-attachment-pill",
    });
  }
  if (attachment.kind === "plugin_resource") {
    const plugin =
      plugins.find(
        (candidate) => candidate.serverId === serverId && candidate.id === attachment.pluginId,
      ) ?? null;
    return pluginEntry({ attachment, plugin, labels, open: call, remove });
  }
  const { kindLabel, numberLabel } = getForgeItemReference(attachment.item);
  return contentEntry({
    key: `${attachment.item.kind}:${attachment.item.number}`,
    content: getForgeItemPillContent(attachment.item),
    open: call,
    openLabel: labels.openGithub(kindLabel, numberLabel),
    onRemove: remove,
    removeLabel: labels.removeGithub(kindLabel, numberLabel),
    testID: "composer-github-attachment-pill",
  });
}

function pluginEntry(input: {
  attachment: Extract<ComposerAttachment, { kind: "plugin_resource" }>;
  plugin: InstalledPlugin | null;
  labels: ComposerAttachmentLabels;
  open: AttachmentEntryActions["open"];
  remove: () => void;
}): AttachmentEntry {
  const { attachment, plugin, labels, open, remove } = input;
  const content: AttachmentPillContent & { sourceTitle: string } = getPluginResourcePillContent(
    attachment,
    plugin,
  );
  return contentEntry({
    key: `${attachment.pluginId}:${attachment.sourceId}:${attachment.item.id}`,
    content,
    // The chip names the item and its identifier; the source's title is in the list's detail.
    type: attachment.item.identifier.trim(),
    open,
    openLabel: labels.openGithub(content.sourceTitle, attachment.item.identifier),
    onRemove: remove,
    removeLabel: labels.removeGithub(content.sourceTitle, attachment.item.identifier),
    testID: "composer-plugin-resource-attachment-pill",
  });
}
