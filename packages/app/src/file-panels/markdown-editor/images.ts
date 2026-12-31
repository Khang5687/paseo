import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createAssistantImageFileAcquisition } from "@/assistant-image/file-acquisition";
import {
  persistAttachmentFromBytes,
  releaseAttachmentPreviewUrl,
  resolveAttachmentPreviewUrl,
} from "@/attachments/service";
import { getAttachmentStore } from "@/attachments/store";
import type { AttachmentMetadata } from "@/attachments/types";
import { resolveMarkdownPreviewImageSource } from "@/components/markdown/image-source";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";

export interface MarkdownEditorImageLoader {
  load(src: string): Promise<string | null>;
  /** Lets go of the page URLs the loader made. */
  dispose(): void;
}

/**
 * Loads the images of the file at `filePath` the way the Markdown preview does: workspace files
 * through the daemon, outside images as written. `output` is the URL a workspace image gets: an
 * object URL in the app's own page, a data URL in the phone's editor page, which cannot reach the
 * app's object URLs.
 */
export function createMarkdownEditorImageLoader(input: {
  filePath: string;
  workspaceRoot: string;
  client: DaemonClient | null;
  serverId: string;
  output: "page-url" | "data-url";
}): MarkdownEditorImageLoader {
  const pageUrls: { attachment: AttachmentMetadata; url: string }[] = [];
  let disposed = false;

  return {
    async load(src) {
      const source = resolveMarkdownPreviewImageSource({
        source: src,
        markdownPath: input.filePath,
        workspaceRoot: input.workspaceRoot,
      });
      if (!source) return null;
      const resolution = resolveAssistantImageSource({
        source,
        workspaceRoot: input.workspaceRoot,
      });
      if (resolution?.kind === "direct") return resolution.uri;
      const client = input.client;
      const acquisition = createAssistantImageFileAcquisition({
        port: client
          ? {
              readFileConditional: (cwd, path, options) =>
                client.readFileConditional(cwd, path, options),
              persist: persistAttachmentFromBytes,
            }
          : null,
        resolution,
        serverId: input.serverId,
        occurrenceKey: `markdown-editor:${input.serverId}:${input.filePath}`,
        unavailableMessage: "Image unavailable",
      });
      if (!acquisition || disposed) return null;
      const { attachment } = await acquisition.locate();
      if (input.output === "data-url") {
        const store = await getAttachmentStore();
        const base64 = await store.encodeBase64({ attachment });
        return `data:${attachment.mimeType};base64,${base64}`;
      }
      const url = await resolveAttachmentPreviewUrl(attachment);
      if (disposed) {
        void releaseAttachmentPreviewUrl({ attachment, url });
        return null;
      }
      pageUrls.push({ attachment, url });
      return url;
    },
    dispose() {
      disposed = true;
      for (const pageUrl of pageUrls.splice(0)) void releaseAttachmentPreviewUrl(pageUrl);
    },
  };
}
