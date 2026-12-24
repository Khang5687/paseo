import { Image } from "react-native";
import { isWeb } from "@/constants/platform";
import { useMemo, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useFetchQueries } from "@/data/query";
import { createAssistantImageFileAcquisition } from "@/assistant-image/file-acquisition";
import {
  persistAttachmentFromBytes,
  resolveAttachmentPreviewUrl,
  releaseAttachmentPreviewUrl,
} from "@/attachments/service";
import { createAssistantImageAcquisitionCache } from "@/assistant-image/acquisition-cache";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { resolveAssistantImageSource } from "@/utils/assistant-image-source";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AttachmentMetadata } from "@/attachments/types";
import { resolveMarkdownPreviewImageSource } from "./image-source";
import { prepareMarkdownSource, type MarkdownDestinations } from "./source";
import { decodeMarkdownImage, getMarkdownImageStatus } from "./image-decoding";
import { useMarkdownOccurrenceContext } from "./occurrence-context";
import type { MarkdownImageSizes } from "./image-sizes";
import type { RasterImageDimensions } from "@/assistant-image/raster-dimensions";

interface AcquiredMarkdownImage {
  uri: string;
  attachment: AttachmentMetadata;
  preDecoded: boolean;
  size?: RasterImageDimensions;
}

function retainAcquiredImage({ uri, attachment }: AcquiredMarkdownImage) {
  const release = retainAttachmentForGarbageCollection(attachment.id);
  return () => {
    release();
    void releaseAttachmentPreviewUrl({ attachment, url: uri });
  };
}

const urls = createAssistantImageAcquisitionCache<AcquiredMarkdownImage>({
  capacity: 200,
  onRetain: retainAcquiredImage,
});

const ephemeralUrls = createAssistantImageAcquisitionCache<AcquiredMarkdownImage>({
  capacity: 64,
  onRetain: retainAcquiredImage,
  evictOnRelease: true,
});

export function retainEphemeralMarkdownOccurrence(scopeKey: string): () => void {
  return ephemeralUrls.retainScope(scopeKey);
}

export interface MarkdownImageContext {
  client?: Pick<DaemonClient, "readFileConditional"> | null;
  workspaceRoot?: string;
  serverId?: string;
  filePath?: string;
  itemTimestampMs?: number;
}

const MAX_READ_RETRIES = 3;

/** The host answers a read of a missing file with Node's own error text. Asking again is no use. */
function shouldRetryRead(failures: number, error: Error): boolean {
  return failures < MAX_READ_RETRIES && !error.message.startsWith("ENOENT");
}

export function useMarkdownSource(
  text: string,
  context: MarkdownImageContext,
  links: {
    commandNames?: ReadonlySet<string>;
    forgeReferencePattern?: string;
    destinations?: MarkdownDestinations;
  } = {},
  /** Identity of this occurrence's image acquisitions. Defaults to context or one per call site. */
  occurrence?: string,
  options?: { ephemeral?: boolean; streaming?: boolean },
) {
  const { t } = useTranslation();
  const ownOccurrence = useId();
  const occurrenceContext = useMarkdownOccurrenceContext();
  const explicitOccurrence = occurrence ?? occurrenceContext.occurrenceKey;
  const isEphemeral =
    options?.ephemeral === true ||
    explicitOccurrence === undefined ||
    occurrenceContext.ephemeral === true;
  const occurrenceKey = explicitOccurrence ?? ownOccurrence;
  const targetCache = isEphemeral ? ephemeralUrls : urls;
  useEffect(
    () => (isEphemeral ? retainEphemeralMarkdownOccurrence(occurrenceKey) : undefined),
    [isEphemeral, occurrenceKey],
  );
  const itemTimestampMs = context.itemTimestampMs ?? occurrenceContext.itemTimestampMs;
  const { commandNames, forgeReferencePattern, destinations = "host" } = links;
  const httpsOnly = destinations === "https";
  const workspaceRoot = httpsOnly ? undefined : context.workspaceRoot;
  const streaming = options?.streaming === true;
  const prepared = useMemo(
    () =>
      prepareMarkdownSource(text, workspaceRoot, {
        supportsSvg: isWeb,
        commandNames,
        forgeReferencePattern,
        destinations,
        // Every reveal of a live reply is new text; caching them would push out settled messages.
        cache: !streaming,
      }),
    [text, workspaceRoot, commandNames, forgeReferencePattern, destinations, streaming],
  );
  const sources = [...new Set(prepared.images.map((image) => image.source))];
  const acquisitions = sources.map((source) => {
    if (httpsOnly) return null;
    const resolved = resolveMarkdownPreviewImageSource({
      source,
      markdownPath: context.filePath ?? "",
      workspaceRoot: context.workspaceRoot,
    });
    return createAssistantImageFileAcquisition({
      port: context.client
        ? {
            readFileConditional: (cwd, path, readOptions) =>
              context.client!.readFileConditional(cwd, path, readOptions),
            persist: persistAttachmentFromBytes,
          }
        : null,
      resolution: resolved
        ? resolveAssistantImageSource({ source: resolved, workspaceRoot: context.workspaceRoot })
        : null,
      serverId: context.serverId,
      occurrenceKey,
      itemTimestampMs,
      unavailableMessage: "Image unavailable",
    });
  });
  const results = useFetchQueries(
    acquisitions.map((acquisition, index) => ({
      queryKey: ["markdownImage", acquisition?.key ?? sources[index]],
      // A host that hasn't connected yet has no client. Its images stay pending until it does: the
      // key doesn't change when the client arrives, so a read that already failed would not run
      // again. Markdown with no host has no client to wait for and falls back to its alt text.
      enabled: acquisition !== null && (context.client != null || !context.serverId),
      retry: context.client ? shouldRetryRead : false,
      immutableWhen: () => true,
      dataShape: "value",
      gcTime: 0,
      queryFn: async () => {
        if (!acquisition) throw new Error("No image acquisition");
        return targetCache.acquire(
          acquisition.key,
          async () => {
            const { attachment, preDecoded, size } = await acquisition.locate();
            const uri = await resolveAttachmentPreviewUrl(attachment);
            return { attachment, uri, preDecoded, size };
          },
          isEphemeral ? occurrenceKey : undefined,
        );
      },
    })),
  );
  // A picture shown before is there from the first frame: no empty box of another height first.
  const acquired = results.map((result, index) => {
    const acquisition = acquisitions[index];
    return result.data ?? (acquisition ? targetCache.peek(acquisition.key) : undefined);
  });
  const retainedEntries = acquired.flatMap((value, index) => {
    const acquisition = acquisitions[index];
    return value && acquisition ? [{ key: acquisition.key, value, acquisition }] : [];
  });
  const retainedSignature = retainedEntries
    .map((entry) => `${entry.key}\0${entry.value.uri}`)
    .join("\u0001");
  const retainedEntriesRef = useRef(retainedEntries);
  retainedEntriesRef.current = retainedEntries;
  useEffect(() => {
    const releases = retainedEntriesRef.current.map(
      ({ key, value }) =>
        targetCache.acquireRetained(key, async () => value, isEphemeral ? occurrenceKey : undefined)
          .release,
    );
    return () => releases.forEach((release) => release());
  }, [isEphemeral, occurrenceKey, retainedSignature, targetCache]);
  useEffect(() => {
    if (typeof itemTimestampMs !== "number" || !Number.isFinite(itemTimestampMs)) {
      return;
    }
    for (const { acquisition, value } of retainedEntriesRef.current) {
      acquisition.seedSnapshot?.(
        { attachment: value.attachment, preDecoded: value.preDecoded, size: value.size },
        itemTimestampMs,
      );
    }
  }, [itemTimestampMs, retainedSignature]);
  const resolved = new Map<string, string>();
  const preDecodedFlags = acquired.map((image) => image?.preDecoded === true);
  acquired.forEach((image, index) => {
    if (image) resolved.set(sources[index]!, image.uri);
  });
  const imageSizes: MarkdownImageSizes = useMemo(
    () =>
      new Map(
        retainedEntriesRef.current.flatMap(({ value }) =>
          value.size ? [[value.uri, value.size] as const] : [],
        ),
      ),
    // The signature names every entry by its URL, and a URL's file never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [retainedSignature],
  );
  const displayUrls = sources.map(
    (source) =>
      resolved.get(source) ?? (/^(https?:|data:|blob:)/i.test(source) ? source : undefined),
  );
  const decoded = useFetchQueries(
    displayUrls.map((uri, index) => ({
      queryKey: ["markdownImageDecode", occurrenceKey, uri ?? sources[index]],
      refetchOnReconnect: true,
      enabled: uri !== undefined && !preDecodedFlags[index],
      immutableWhen: () => true,
      dataShape: "value",
      gcTime: 0,
      queryFn: () => {
        if (!uri) throw new Error("No image URL to decode");
        return decodeMarkdownImage(uri, Image.getSize);
      },
    })),
  );
  const statuses = sources.map((_source, index) =>
    getMarkdownImageStatus({
      canAcquire: acquisitions[index] !== null,
      url: displayUrls[index],
      acquisitionFailed: results[index].isError,
      decodeFailed: !preDecodedFlags[index] && decoded[index].isError,
      decoded: preDecodedFlags[index] || decoded[index].data === true,
    }),
  );
  const unavailableImages = new Set(
    sources.filter((_source, index) => statuses[index] === "unavailable"),
  );
  const pendingImages = new Set(sources.filter((_source, index) => statuses[index] === "pending"));
  // An image Paseo tried to show and could not. One it never asks for, such as a path in Markdown
  // that belongs to no host, stays its alt text.
  const failedImages = new Set(
    sources.filter(
      (_source, index) =>
        (context.client != null && results[index].isError) ||
        (!preDecodedFlags[index] && decoded[index].isError),
    ),
  );
  const describeMissing = ({ source, alt }: { source: string; alt: string }) => {
    if (!failedImages.has(source)) return alt;
    const label = alt.trim();
    return label
      ? t("agentStream.pictureNotFound.named", { label })
      : t("agentStream.pictureNotFound.unnamed");
  };
  return {
    imageSizes,
    /** Native: every picture on show has a size in its file, so the library can fit each box. */
    measuredPictures:
      !isWeb &&
      acquired.some((image) => image?.size) &&
      statuses.every((status, index) => status === "unavailable" || acquired[index]?.size),
    markdown: prepared.render(resolved, unavailableImages, pendingImages, describeMissing),
    linkRecognition: prepared.linkRecognition,
    linkSource: prepared.linkSource,
    imageSources: Object.fromEntries([...resolved].map(([source, url]) => [url, source])),
  };
}
