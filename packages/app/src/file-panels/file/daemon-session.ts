import {
  DaemonConnectionError,
  type DaemonClient,
  type FileReadResult,
} from "@getpaseo/client/internal/daemon-client";
import type { FileVersion } from "@getpaseo/protocol/messages";
import { createAssistantImageFilePreviewAttachmentId } from "@/assistant-image/acquisition-cache";
import {
  computeSampledByteFingerprint,
  parseRasterImageDimensions,
} from "@/assistant-image/raster-dimensions";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import {
  findExistingAttachment,
  persistAttachmentFromBytes,
  readAttachmentBytes,
  releaseAttachmentPreviewUrl,
  resolveAttachmentPreviewUrl,
} from "@/attachments/service";
import type { AttachmentMetadata, FindAttachmentInput } from "@/attachments/types";
import { createPreviewAttachmentId, getFileNameFromPath } from "@/attachments/utils";
import {
  defaultWorkspaceFileCache,
  type WorkspaceFileCache,
} from "@/attachments/workspace-file-cache";
import { canServeMedia, openMediaAddress } from "@/media-stream/address";
import { readHostPieces } from "@/media-stream/copy-pieces";
import { HostFile, HostFileChangedError } from "@/media-stream/host-file";
import { LinkPace } from "@/media-stream/link-pace";
import { openPiecesSource } from "@/media-stream/pieces-source";
import type { FileKind, FileObservation, FileSession } from "./handle";

export interface DaemonFileFeatures {
  // COMPAT(workspaceFileEditing): added in v0.2.0, remove after 2027-01-18 once daemon floor >= v0.2.0.
  workspaceFileEditing: boolean;
  // COMPAT(fileByteWrites): added in v0.13.0, remove gate after 2027-04-20.
  fileByteWrites: boolean;
  // COMPAT(fileRangeReads): added in v0.22.4, remove gate after 2027-06-29.
  fileRangeReads: boolean;
  // COMPAT(videoSmallCopies): added in v0.22.4, remove gate after 2027-06-29.
  videoSmallCopies: boolean;
}

/** Everything a client reads comes over one link, so the next file starts with what is known of it. */
const paces = new WeakMap<DaemonClient, LinkPace>();

function linkPaceOf(client: DaemonClient): LinkPace {
  let pace = paces.get(client);
  if (!pace) {
    pace = new LinkPace();
    paces.set(client, pace);
  }
  return pace;
}

export interface DaemonFileSessionOptions {
  serverId?: string;
  fileCache?: WorkspaceFileCache;
  findAttachment?: (input: FindAttachmentInput) => Promise<AttachmentMetadata | null>;
  readAttachmentBytes?: (attachment: AttachmentMetadata) => Promise<Uint8Array>;
  persistAttachment?: (input: {
    id?: string;
    bytes: Uint8Array;
    mimeType?: string;
    fileName?: string | null;
  }) => Promise<AttachmentMetadata>;
  resolvePreviewUrl?: (attachment: AttachmentMetadata) => Promise<string>;
  releasePreviewUrl?: (input: { attachment: AttachmentMetadata; url: string }) => Promise<void>;
  retainAttachment?: (attachmentId: string) => () => void;
}

async function loadVerifiedCachedFile(options: {
  cacheTarget: { serverId: string; cwd: string; path: string };
  fileCache: WorkspaceFileCache;
  findAttachment: (input: FindAttachmentInput) => Promise<AttachmentMetadata | null>;
}) {
  const { cacheTarget, fileCache, findAttachment } = options;
  const cached = await fileCache.get(cacheTarget);
  if (!cached) {
    return null;
  }
  const found = await findAttachment({
    id: cached.attachment.id,
    mimeType: cached.attachment.mimeType,
    fileName: cached.attachment.fileName,
    storageKey: cached.attachment.storageKey,
  });
  const localValid =
    found !== null &&
    (cached.size <= 0 || found.byteSize == null || found.byteSize === cached.size);
  if (localValid) {
    return { cached, verifiedAttachment: found };
  }
  await fileCache.delete(cacheTarget);
  return null;
}

async function persistReadImageFileCache(options: {
  cacheTarget: { serverId: string; cwd: string; path: string };
  targetPath: string;
  file: FileReadResult;
  fileCache: WorkspaceFileCache;
  persistAttachment: NonNullable<DaemonFileSessionOptions["persistAttachment"]>;
  persistedByBytes: WeakMap<Uint8Array, AttachmentMetadata>;
}): Promise<void> {
  const { cacheTarget, targetPath, file, fileCache, persistAttachment, persistedByBytes } = options;
  if (file.kind !== "image" || !file.revision) {
    return;
  }
  const resolvedPath = file.path || targetPath;
  const dimensions = parseRasterImageDimensions(file.bytes);
  const attachment = await persistAttachment({
    id: createAssistantImageFilePreviewAttachmentId({
      serverId: cacheTarget.serverId,
      mimeType: file.mime,
      path: resolvedPath,
      size: file.size,
      modifiedAt: file.modifiedAt,
      revision: file.revision,
      byteFingerprint: computeSampledByteFingerprint(file.bytes),
      contentLength: file.bytes.byteLength,
    }),
    bytes: file.bytes,
    mimeType: file.mime,
    fileName: getFileNameFromPath(resolvedPath),
  });
  persistedByBytes.set(file.bytes, attachment);
  await fileCache.set({
    ...cacheTarget,
    revision: file.revision,
    attachment,
    size: file.size,
    mimeType: file.mime,
    modifiedAt: file.modifiedAt,
    ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
  });
}

async function readCachedOrRemoteFile(options: {
  client: DaemonClient;
  target: { cwd: string; path: string };
  cacheTarget: { serverId: string; cwd: string; path: string } | null;
  fileCache: WorkspaceFileCache;
  findAttachment: (input: FindAttachmentInput) => Promise<AttachmentMetadata | null>;
  readCachedBytes: (attachment: AttachmentMetadata) => Promise<Uint8Array>;
  persistedByBytes: WeakMap<Uint8Array, AttachmentMetadata>;
}): Promise<{ file: FileReadResult; fromCache: boolean }> {
  const {
    client,
    target,
    cacheTarget,
    fileCache,
    findAttachment,
    readCachedBytes,
    persistedByBytes,
  } = options;
  const verified = cacheTarget
    ? await loadVerifiedCachedFile({ cacheTarget, fileCache, findAttachment })
    : null;

  const conditional = await client.readFileConditional(
    target.cwd,
    target.path,
    verified && cacheTarget ? { ifRevision: verified.cached.revision } : undefined,
  );
  if (conditional.status === "modified") {
    const { status: _status, ...modifiedFile } = conditional;
    return { file: modifiedFile, fromCache: false };
  }

  if (verified && cacheTarget) {
    try {
      const localBytes = await readCachedBytes(verified.verifiedAttachment);
      if (verified.cached.size <= 0 || localBytes.byteLength === verified.cached.size) {
        persistedByBytes.set(localBytes, verified.verifiedAttachment);
        return {
          file: {
            bytes: localBytes,
            size: conditional.size || verified.cached.size,
            modifiedAt: conditional.modifiedAt || verified.cached.modifiedAt || "",
            revision: conditional.revision || verified.cached.revision,
            path: conditional.path,
            mime: conditional.mime,
            kind: conditional.kind,
          },
          fromCache: true,
        };
      }
    } catch {
      // Fall back to a full read if local cached bytes vanished or failed to read.
    }
    await fileCache.delete(cacheTarget);
  }

  const fullConditional = await client.readFileConditional(target.cwd, target.path);
  if (fullConditional.status !== "modified") {
    throw new Error("File unavailable.");
  }
  const { status: _status, ...modifiedFile } = fullConditional;
  return { file: modifiedFile, fromCache: false };
}

/** A file session over a daemon connection. */
export function createDaemonFileSession(
  client: DaemonClient,
  features: DaemonFileFeatures,
  options?: DaemonFileSessionOptions,
): FileSession {
  const serverId = options?.serverId;
  const fileCache = options?.fileCache ?? defaultWorkspaceFileCache;
  const findAttachment = options?.findAttachment ?? findExistingAttachment;
  const readCachedBytes = options?.readAttachmentBytes ?? readAttachmentBytes;
  const persistAttachment = options?.persistAttachment ?? persistAttachmentFromBytes;
  const resolveUrl = options?.resolvePreviewUrl ?? resolveAttachmentPreviewUrl;
  const releaseUrl = options?.releasePreviewUrl ?? releaseAttachmentPreviewUrl;
  const retainAttachment = options?.retainAttachment ?? retainAttachmentForGarbageCollection;
  const canRetry = (error: unknown) =>
    error instanceof DaemonConnectionError || !client.isConnected;
  const persistedByBytes = new WeakMap<Uint8Array, AttachmentMetadata>();

  return {
    async observe(target, onObservation) {
      if (!features.workspaceFileEditing) {
        // COMPAT(workspaceFileEditing): the host cannot observe files; its read is the stat.
        return {
          initial: statFromRead(await client.readFile(target.cwd, target.path)),
          unsubscribe() {},
        };
      }
      let kind: { kind: FileKind; mimeType: string } | null = null;
      const classify = (version: FileVersion): FileObservation => {
        if (version.status !== "ready") return version;
        if (version.kind && version.mimeType) {
          kind = { kind: version.kind, mimeType: version.mimeType };
        }
        // COMPAT(fileVersionKind): added in v0.13.0, remove after 2027-04-20. Older daemons
        // classify a file only when reading it; the first read's kind stands for later versions.
        if (!kind) return { ...version, status: "error", error: "The file has no kind." };
        return { ...version, ...kind };
      };
      const subscription = await client.subscribeFile(target, (version) =>
        onObservation(classify(version)),
      );
      const initial = subscription.initial;
      if (initial.status === "ready" && !initial.kind) {
        // COMPAT(fileVersionKind): see above.
        const read = statFromRead(await client.readFile(target.cwd, target.path));
        kind = { kind: read.kind, mimeType: read.mimeType };
      }
      return {
        initial: classify(initial),
        unsubscribe() {
          // A host that went away mid-unsubscribe has nothing left to stop.
          subscription.unsubscribe().catch(() => undefined);
        },
      };
    },
    async read(target) {
      const cacheTarget = serverId ? { serverId, cwd: target.cwd, path: target.path } : null;
      const { file, fromCache } = await readCachedOrRemoteFile({
        client,
        target,
        cacheTarget,
        fileCache,
        findAttachment,
        readCachedBytes,
        persistedByBytes,
      });
      if (cacheTarget && !fromCache) {
        await persistReadImageFileCache({
          cacheTarget,
          targetPath: target.path,
          file,
          fileCache,
          persistAttachment,
          persistedByBytes,
        });
      }
      return file;
    },
    async write({ target, content, ...expected }) {
      if (!features.workspaceFileEditing) throw new Error("Update the host to edit files.");
      if (typeof content === "string") {
        return client.writeFile({ ...target, content, ...expected });
      }
      if (!features.fileByteWrites) throw new Error("Update the host to write binary files.");
      return client.writeFile({
        ...target,
        content: bytesToBase64(content),
        contentEncoding: "base64",
        ...expected,
      });
    },
    async create({ cwd, path }) {
      const nameStart = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
      const created = await client.createFileEntry({
        cwd,
        parentPath: path.slice(0, Math.max(nameStart - 1, 0)) || ".",
        name: path.slice(nameStart),
        kind: "file",
      });
      if (!created.success) throw new Error(created.error ?? "The file could not be created.");
    },
    async createUrl({ target, bytes, mimeType }) {
      const attachment =
        persistedByBytes.get(bytes) ??
        (await persistAttachment({
          id: createPreviewAttachmentId({
            mimeType,
            path: `${target.cwd}/${target.path}`,
            contentLength: bytes.byteLength,
            contentKey: String(Date.now()),
          }),
          bytes,
          mimeType,
          fileName: getFileNameFromPath(target.path),
        }));
      const releaseRetention = retainAttachment(attachment.id);
      let url: string;
      try {
        url = await resolveUrl(attachment);
      } catch (error) {
        releaseRetention();
        throw error;
      }
      return {
        url,
        release() {
          releaseRetention();
          void releaseUrl({ attachment, url });
        },
      };
    },
    async openStream(target, stat, keepWhole) {
      const { size, mimeType, revision } = stat;
      if (!features.fileRangeReads || !canServeMedia || !revision) return null;
      const file = new HostFile({
        size,
        async readPart(offset, length) {
          const part = await client.readFileRange(target.cwd, target.path, { offset, length });
          if (part.revision !== revision) throw new HostFileChangedError();
          return part.bytes;
        },
        canRetry,
        pace: linkPaceOf(client),
        ...(keepWhole ? { onWhole: keepWhole.keep, keepWholeBytes: keepWhole.maxBytes } : {}),
      });
      const name = `media.${/\.(\w+)$/.exec(target.path)?.[1] ?? "bin"}`;
      const media = {
        size,
        mimeType,
        version: revision,
        stream: (start: number, end: number) => file.stream(start, end),
      };
      const address = await openMediaAddress((asked) => (asked === name ? media : null));
      return {
        url: `${address.base}${name}`,
        release() {
          address.close();
          file.close();
        },
      };
    },
    linkSpeed: () => linkPaceOf(client).speed(),
    async findSmallCopy(target, { size, mimeType, revision }) {
      if (!features.videoSmallCopies || !revision || !mimeType.startsWith("video/")) return null;
      const copy = await client.getSmallCopy(target.cwd, target.path);
      if (!copy) return null;
      const { durationSeconds } = copy;
      const pace = linkPaceOf(client);
      return {
        originalSpeed: (size * 8) / durationSeconds,
        pace,
        async open(onRefused) {
          const viewing = createViewingId();
          const pieces = readHostPieces({
            durationSeconds,
            pace,
            canRetry,
            onRefused,
            async readPart(piece, offset, length) {
              const range = { offset, length };
              const wanted = { piece, viewing };
              const part = await client.readFileRange(target.cwd, target.path, range, wanted);
              if (part.revision !== revision) throw new HostFileChangedError();
              return part.bytes;
            },
          });
          const source = await openPiecesSource(pieces);
          return {
            url: source.url,
            pieces: source.pieces,
            release() {
              source.close();
              pieces.close();
            },
          };
        },
      };
    },
  };
}

let viewings = 0;

/** Tells the host one opened player from another, also from those of other devices. */
function createViewingId(): string {
  viewings += 1;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${viewings}`;
}

function statFromRead(file: FileReadResult): Extract<FileObservation, { status: "ready" }> {
  return {
    status: "ready",
    size: file.size,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
    kind: file.kind,
    mimeType: file.mime,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
