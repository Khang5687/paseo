import { Image } from "react-native";
import { isWeb } from "@/constants/platform";
import { useMemo, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useLocalQueries } from "@/data/query";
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
import type { MarkdownMatcherPattern } from "@/markdown-matchers/pattern";
import {
  prepareMarkdownSource,
  type MarkdownDestinations,
  type PreparedMarkdownSource,
} from "./source";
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

const MAX_DECODED_IMAGE_URLS = 256;
const MAX_DECODED_CACHE_KEY_LENGTH = 4096;
const decodedImageUrls = new Set<string>();
const EMPTY_IMAGE_SOURCES: Record<string, string> = Object.freeze({});
const EMPTY_IMAGE_SIZES: MarkdownImageSizes = new Map();

function rememberDecodedImageUrl(uri: string): void {
  if (uri.length > MAX_DECODED_CACHE_KEY_LENGTH) return;
  if (decodedImageUrls.has(uri)) {
    decodedImageUrls.delete(uri);
  } else if (decodedImageUrls.size >= MAX_DECODED_IMAGE_URLS) {
    const oldest = decodedImageUrls.values().next().value;
    if (oldest !== undefined) decodedImageUrls.delete(oldest);
  }
  decodedImageUrls.add(uri);
}

function hasDecodedImageUrl(uri: string): boolean {
  if (!decodedImageUrls.has(uri)) return false;
  decodedImageUrls.delete(uri);
  decodedImageUrls.add(uri);
  return true;
}

function retainAcquiredImage({ uri, attachment }: AcquiredMarkdownImage) {
  const release = retainAttachmentForGarbageCollection(attachment.id);
  return () => {
    decodedImageUrls.delete(uri);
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

export interface MarkdownSourceLinks {
  commandNames?: ReadonlySet<string>;
  forgeReferencePattern?: string;
  destinations?: MarkdownDestinations;
  /** Pass a stable array; a new one prepares the text again. */
  matcherPatterns?: readonly MarkdownMatcherPattern[];
}

export interface ResolvedMarkdownSource {
  markdown: string;
  linkRecognition: PreparedMarkdownSource["linkRecognition"];
  linkSource: PreparedMarkdownSource["linkSource"];
  isBuiltInLink: PreparedMarkdownSource["isBuiltInLink"];
  builtInLinkPattern: PreparedMarkdownSource["builtInLinkPattern"];
  images: PreparedMarkdownSource["images"];
  imageSources: Record<string, string>;
  /** The size in the file of each picture on show, by its URL. */
  imageSizes: MarkdownImageSizes;
  /** Native: every picture on show has a size in its file, so the library can fit each box. */
  measuredPictures: boolean;
}

export function usePreparedMarkdownSource(
  text: string,
  workspaceRoot: string | undefined,
  links: MarkdownSourceLinks = {},
  options?: { streaming?: boolean },
): PreparedMarkdownSource {
  const { commandNames, forgeReferencePattern, destinations = "host", matcherPatterns } = links;
  const resolvedWorkspaceRoot = destinations === "https" ? undefined : workspaceRoot;
  const streaming = options?.streaming === true;
  return useMemo(
    () =>
      prepareMarkdownSource(text, resolvedWorkspaceRoot, {
        supportsSvg: isWeb,
        commandNames,
        forgeReferencePattern,
        destinations,
        matcherPatterns,
        // Every reveal of a live reply is new text; caching them would push out settled messages.
        cache: !streaming,
      }),
    [
      text,
      resolvedWorkspaceRoot,
      commandNames,
      forgeReferencePattern,
      destinations,
      matcherPatterns,
      streaming,
    ],
  );
}

/** Fast path for image-free Markdown so callers skip TanStack query observers altogether. */
export function finalizeImageFreeMarkdownSource(
  prepared: PreparedMarkdownSource,
): ResolvedMarkdownSource {
  return {
    markdown: prepared.render(),
    linkRecognition: prepared.linkRecognition,
    linkSource: prepared.linkSource,
    isBuiltInLink: prepared.isBuiltInLink,
    builtInLinkPattern: prepared.builtInLinkPattern,
    images: prepared.images,
    imageSources: EMPTY_IMAGE_SOURCES,
    imageSizes: EMPTY_IMAGE_SIZES,
    measuredPictures: false,
  };
}

export function useResolvedMarkdownImages(
  prepared: PreparedMarkdownSource,
  context: MarkdownImageContext,
  destinations: MarkdownDestinations = "host",
  /** Identity of this occurrence's image acquisitions. Defaults to context or one per call site. */
  occurrence?: string,
  options?: { ephemeral?: boolean },
): ResolvedMarkdownSource {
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
  const httpsOnly = destinations === "https";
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
  const results = useLocalQueries(
    acquisitions.map((acquisition, index) => {
      // Seed from the bounded acquisition cache synchronously so workspace revisits never flash
      // PENDING_MARKDOWN_IMAGE and trigger a second full Markdown parse/draw. Keep gcTime: 0 so
      // TanStack Query drops unmounted queries instead of holding URLs that `targetCache` evicted.
      const cached = acquisition ? targetCache.peek(acquisition.key) : undefined;
      return {
        queryKey: ["markdownImage", acquisition?.key ?? sources[index]],
        // A host that hasn't connected yet has no client. Its images stay pending until it does: the
        // key doesn't change when the client arrives, so a read that already failed would not run
        // again. Markdown with no host has no client to wait for and falls back to its alt text.
        enabled: acquisition !== null && (context.client != null || !context.serverId),
        immutableWhen: () => true,
        dataShape: "value" as const,
        gcTime: 0,
        retry: context.client ? shouldRetryRead : false,
        ...(cached !== undefined ? { initialData: cached } : {}),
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
      };
    }),
  );
  const retainedEntries = results.flatMap(({ data: value }, index) => {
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
  const preDecodedFlags = results.map((result) => result.data?.preDecoded === true);
  results.forEach((result, index) => {
    if (result.data) resolved.set(sources[index]!, result.data.uri);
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
  const decoded = useLocalQueries(
    displayUrls.map((uri, index) => {
      const isRemoteUrl = uri !== undefined && /^https?:/i.test(uri);
      const alreadyDecoded =
        uri !== undefined && !preDecodedFlags[index] && !isEphemeral && hasDecodedImageUrl(uri);
      return {
        queryKey: ["markdownImageDecode", occurrenceKey, uri ?? sources[index]],
        refetchOnReconnect: true,
        refetchOnWindowFocus: false,
        enabled: uri !== undefined && !preDecodedFlags[index],
        // Local/data URLs are retained locally for the cache entry's lifetime; remote HTTP(S)
        // URLs (such as signed links) render synchronously from the last successful decode and
        // revalidate in the background so expired links restore their alt-text fallback.
        ...(isRemoteUrl ? { staleTimeMs: 0 } : { immutableWhen: () => true }),
        dataShape: "value" as const,
        gcTime: 0,
        ...(alreadyDecoded ? { initialData: true as const } : {}),
        queryFn: async () => {
          if (!uri) throw new Error("No image URL to decode");
          try {
            const ok = await decodeMarkdownImage(uri, Image.getSize);
            if (!isEphemeral) rememberDecodedImageUrl(uri);
            return ok;
          } catch (error) {
            decodedImageUrls.delete(uri);
            throw error;
          }
        },
      };
    }),
  );
  const statuses = sources.map((_source, index) =>
    getMarkdownImageStatus({
      canAcquire: acquisitions[index] !== null,
      url: displayUrls[index],
      acquisitionFailed: results[index].isError,
      decodeFailed:
        !preDecodedFlags[index] && (decoded[index].isError || decoded[index].isRefetchError),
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
    measuredPictures:
      !isWeb &&
      imageSizes.size > 0 &&
      statuses.every(
        (status, index) => status === "unavailable" || results[index].data?.size !== undefined,
      ),
    markdown: prepared.render(resolved, unavailableImages, pendingImages, describeMissing),
    linkRecognition: prepared.linkRecognition,
    linkSource: prepared.linkSource,
    isBuiltInLink: prepared.isBuiltInLink,
    builtInLinkPattern: prepared.builtInLinkPattern,
    images: prepared.images,
    imageSources: Object.fromEntries([...resolved].map(([source, url]) => [url, source])),
  };
}

export function useMarkdownSource(
  text: string,
  context: MarkdownImageContext,
  links: MarkdownSourceLinks = {},
  /** Identity of this occurrence's image acquisitions. Defaults to context or one per call site. */
  occurrence?: string,
  options?: { ephemeral?: boolean; streaming?: boolean },
): ResolvedMarkdownSource {
  const prepared = usePreparedMarkdownSource(text, context.workspaceRoot, links, {
    streaming: options?.streaming,
  });
  return useResolvedMarkdownImages(prepared, context, links.destinations, occurrence, options);
}
