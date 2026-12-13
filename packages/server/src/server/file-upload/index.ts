import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rm,
  stat,
  statfs,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";

import { FileTransferOpcode, type FileTransferFrame } from "@getpaseo/protocol/binary-frames/index";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { UploadedFileAttachment, UploadedImage } from "@getpaseo/protocol/messages";
import { FILE_COPY_UPLOAD_NAME } from "../file-copies/uploads.js";
import type { AgentAttachment, FileUploadRequest, FileUploadResponse } from "../messages.js";
import {
  createLegacyUploadFile,
  createUploadFile,
  removeUploadFile,
  sanitizeUploadFileName,
  type UploadFile,
} from "./upload-location.js";

export const MAX_UPLOADED_IMAGE_BYTES = 50 * 1024 * 1024;
/** Largest file one `file.upload.request` may declare. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;
/** An upload is refused when it would leave less than this free on the uploads disk. */
export const MIN_FREE_DISK_BYTES_AFTER_UPLOAD = 2 * 1024 * 1024 * 1024;
const READ_UPLOAD_OPEN_FLAGS =
  process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW;

export interface ResolvedUploadedImageFile {
  bytes: Buffer;
  resolvedPath: string;
  size: number;
}

/**
 * Reads an uploaded image from disk after proving its canonical realpath is strictly
 * inside `join(paseoHome, "uploads")` and that the opened target is a bounded regular file.
 */
export async function readUploadedImageFile(input: {
  paseoHome: string;
  uploadedImage: UploadedImage;
}): Promise<ResolvedUploadedImageFile> {
  const uploadsRootPath = join(input.paseoHome, "uploads");
  let uploadsRoot: string;
  try {
    uploadsRoot = await realpath(uploadsRootPath);
  } catch {
    throw new Error("Uploaded image path is outside the uploads directory.");
  }

  const candidatePath = input.uploadedImage.path.trim();
  if (!candidatePath) {
    throw new Error("Uploaded image path is outside the uploads directory.");
  }

  let resolvedPath: string;
  try {
    resolvedPath = await realpath(candidatePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new Error(`Uploaded image not found: ${input.uploadedImage.fileName}`, {
        cause: error,
      });
    }
    throw error;
  }

  const rel = relative(uploadsRoot, resolvedPath);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error("Uploaded image path is outside the uploads directory.");
  }

  const handle = await open(resolvedPath, READ_UPLOAD_OPEN_FLAGS);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new Error("Uploaded image path is not a regular file.");
    }
    if (stats.size > MAX_UPLOADED_IMAGE_BYTES) {
      throw new Error(
        `Uploaded image exceeds the ${MAX_UPLOADED_IMAGE_BYTES} byte limit (${stats.size} bytes).`,
      );
    }
    const bytes = await handle.readFile();
    return { bytes, resolvedPath, size: bytes.byteLength };
  } finally {
    await handle.close();
  }
}

/** Saves an image a client sent inline, so records can name the file instead of its bytes. */
export async function writeUploadedImage(input: {
  paseoHome: string;
  data: string;
  mimeType: string;
}): Promise<UploadedFileAttachment & { role: "image" }> {
  const bytes = Buffer.from(input.data, "base64");
  const subtype = input.mimeType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
  const fileName = `image.${subtype}`;
  const file = await createUploadFile(input.paseoHome, fileName);
  await writeFile(file.path, bytes);
  return {
    type: "uploaded_file",
    role: "image",
    id: file.id,
    fileName,
    mimeType: input.mimeType,
    size: bytes.byteLength,
    path: file.path,
  };
}

interface FileUploadStoreOptions {
  paseoHome: string;
  staleUploadTimeoutMs?: number;
  /** Free bytes on the disk that holds `path`; tests replace it to fake a full disk. */
  freeDiskBytes?: (path: string) => Promise<number>;
}

async function readFreeDiskBytes(path: string): Promise<number> {
  const stats = await statfs(path);
  return stats.bavail * stats.bsize;
}

interface PendingUpload {
  requestId: string;
  // Set when the file is created, on the file-begin frame.
  location: UploadFile | null;
  source: object;
  completed: boolean;
  finished(response: FileUploadResponse | null): void;
  fileName: string;
  mimeType: string;
  size: number;
  receivedBytes: number;
  handle: FileHandle | null;
  staleTimeout: ReturnType<typeof setTimeout>;
  queue: Promise<void>;
  cleanup?: Promise<void>;
}

export class FileUploadStore {
  private static readonly defaultStaleUploadTimeoutMs = 10 * 60 * 1000;

  private readonly paseoHome: string;
  private readonly staleUploadTimeoutMs: number;
  private readonly freeDiskBytes: (path: string) => Promise<number>;
  private readonly defaultSource = {};
  private readonly pending = new Map<object, Map<string, PendingUpload>>();

  constructor(options: FileUploadStoreOptions) {
    this.paseoHome = options.paseoHome;
    this.staleUploadTimeoutMs =
      options.staleUploadTimeoutMs ?? FileUploadStore.defaultStaleUploadTimeoutMs;
    this.freeDiskBytes = options.freeDiskBytes ?? readFreeDiskBytes;
  }

  beginUpload(
    request: FileUploadRequest,
    source: object = this.defaultSource,
    finished: (response: FileUploadResponse | null) => void = () => {},
  ): () => Promise<void> {
    const existingUpload = this.pending.get(source)?.get(request.requestId);
    if (existingUpload) void this.cancel(existingUpload).catch(() => {});
    const fileName = sanitizeUploadFileName(request.fileName);
    const upload: PendingUpload = {
      requestId: request.requestId,
      location: null,
      source,
      completed: false,
      finished,
      fileName,
      mimeType: request.mimeType,
      size: request.size,
      receivedBytes: 0,
      handle: null,
      staleTimeout: this.createStaleUploadTimeout(source, request.requestId),
      queue: Promise.resolve(),
    };
    const uploads = this.pending.get(source) ?? new Map<string, PendingUpload>();
    uploads.set(request.requestId, upload);
    this.pending.set(source, uploads);
    return () => this.cancel(upload);
  }

  async receiveFrame(
    frame: FileTransferFrame,
    source: object = this.defaultSource,
  ): Promise<FileUploadResponse | null> {
    const upload = this.pending.get(source)?.get(frame.requestId);
    if (!upload) {
      return null;
    }
    this.refreshStaleUploadTimeout(upload);

    const operation = upload.queue.then(() => this.applyFrame(upload, frame));
    void operation.then(
      (response) => {
        if (response) upload.finished(response);
        return undefined;
      },
      () => upload.finished(null),
    );
    upload.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async applyFrame(
    upload: PendingUpload,
    frame: FileTransferFrame,
  ): Promise<FileUploadResponse | null> {
    if (this.pending.get(upload.source)?.get(upload.requestId) !== upload) {
      return null;
    }

    try {
      if (frame.opcode === FileTransferOpcode.FileBegin) {
        await this.startWriting(upload);
        return null;
      }
      if (frame.opcode === FileTransferOpcode.FileChunk) {
        await this.writeChunk(upload, frame.payload);
        return null;
      }
      return await this.completeUpload(upload);
    } catch (error) {
      await this.removeFailedUpload(upload);
      return buildUploadResponse(upload, getErrorMessage(error));
    }
  }

  private async startWriting(upload: PendingUpload): Promise<void> {
    if (upload.location) throw new Error("Upload begin frame repeated.");
    if (upload.size > MAX_UPLOAD_BYTES) {
      throw new Error(
        `${upload.fileName} is larger than the host's ${formatGiB(MAX_UPLOAD_BYTES)} upload limit.`,
      );
    }
    const uploadsRoot = join(this.paseoHome, "uploads");
    await mkdir(uploadsRoot, { recursive: true });
    const freeBytes = await this.freeDiskBytes(uploadsRoot);
    if (freeBytes - upload.size < MIN_FREE_DISK_BYTES_AFTER_UPLOAD) {
      throw new Error(
        `Not enough disk space on the host for ${upload.fileName}: ${formatGiB(freeBytes)} free, and uploads must leave ${formatGiB(MIN_FREE_DISK_BYTES_AFTER_UPLOAD)} free.`,
      );
    }
    // Copy uploads are internal and deleted as a whole folder; chat uploads get a dated path.
    upload.location =
      upload.fileName === FILE_COPY_UPLOAD_NAME
        ? await createLegacyUploadFile(this.paseoHome, upload.fileName)
        : await createUploadFile(this.paseoHome, upload.fileName);
    upload.fileName = basename(upload.location.path);
    upload.handle = await open(upload.location.path, "w");
  }

  private async writeChunk(upload: PendingUpload, bytes: Uint8Array): Promise<void> {
    if (!upload.handle) {
      throw new Error("Upload chunks arrived before file begin.");
    }
    const nextReceivedBytes = upload.receivedBytes + bytes.byteLength;
    if (nextReceivedBytes > upload.size) {
      throw new Error(
        `Upload exceeded declared size: expected ${upload.size}, received ${nextReceivedBytes}.`,
      );
    }
    let written = 0;
    while (written < bytes.byteLength) {
      const { bytesWritten } = await upload.handle.write(bytes, written);
      written += bytesWritten;
    }
    upload.receivedBytes += bytes.byteLength;
  }

  private async completeUpload(upload: PendingUpload): Promise<FileUploadResponse> {
    if (!upload.location) throw new Error("Upload ended before file begin.");
    this.clearPendingUpload(upload);
    await this.closeHandle(upload);
    if (upload.receivedBytes !== upload.size) {
      await this.removeUploadedFile(upload);
      return buildUploadResponse(
        upload,
        `Upload size mismatch: expected ${upload.size}, received ${upload.receivedBytes}.`,
      );
    }
    await assertUploadedFileMatches(upload.location, upload.size);
    upload.completed = true;
    return buildUploadResponse(upload, null);
  }

  private createStaleUploadTimeout(
    source: object,
    requestId: string,
  ): ReturnType<typeof setTimeout> {
    const timeout = setTimeout(() => {
      const upload = this.pending.get(source)?.get(requestId);
      if (upload) void this.cancel(upload).catch(() => {});
    }, this.staleUploadTimeoutMs);
    timeout.unref?.();
    return timeout;
  }

  private refreshStaleUploadTimeout(upload: PendingUpload): void {
    clearTimeout(upload.staleTimeout);
    upload.staleTimeout = this.createStaleUploadTimeout(upload.source, upload.requestId);
  }

  private cancel(upload: PendingUpload): Promise<void> {
    if (upload.cleanup) return upload.cleanup;
    this.clearPendingUpload(upload);
    upload.cleanup = upload.queue.then(async () => {
      if (!upload.completed) await this.removeUploadedFile(upload);
      return undefined;
    });
    upload.finished(null);
    return upload.cleanup;
  }

  private clearPendingUpload(upload: PendingUpload): void {
    clearTimeout(upload.staleTimeout);
    const uploads = this.pending.get(upload.source);
    if (uploads?.get(upload.requestId) === upload) uploads.delete(upload.requestId);
    if (uploads?.size === 0) this.pending.delete(upload.source);
  }

  private async removeFailedUpload(upload: PendingUpload): Promise<void> {
    this.clearPendingUpload(upload);
    await this.removeUploadedFile(upload);
  }

  private async removeUploadedFile(upload: PendingUpload): Promise<void> {
    await this.closeHandle(upload);
    if (!upload.location) return;
    // Something may have replaced the file with a folder before the end frame.
    await rm(upload.location.path, { recursive: true, force: true });
    await removeUploadFile(this.paseoHome, upload.location.id);
  }

  private async closeHandle(upload: PendingUpload): Promise<void> {
    const handle = upload.handle;
    if (!handle) return;
    upload.handle = null;
    await handle.close();
  }
}

/**
 * Refuses a message whose uploaded files are gone from this host, so the sender sees the
 * failure instead of the agent being handed a path with nothing behind it.
 */
export async function assertUploadedFilesExist(
  attachments: readonly AgentAttachment[] | undefined,
): Promise<void> {
  const missing: string[] = [];
  for (const attachment of attachments ?? []) {
    if (attachment.type !== "uploaded_file") continue;
    const present = await stat(attachment.path).then(
      (stats) => stats.isFile(),
      () => false,
    );
    if (!present) missing.push(`"${attachment.fileName}"`);
  }
  if (missing.length === 0) return;
  const subject =
    missing.length === 1
      ? `Attached file ${missing[0]} is`
      : `Attached files ${missing.join(", ")} are`;
  throw new Error(`${subject} no longer on this host. Remove it and attach it again.`);
}

function buildUploadResponse(upload: PendingUpload, error: string | null): FileUploadResponse {
  return {
    type: "file.upload.response",
    payload: {
      requestId: upload.requestId,
      file:
        error || !upload.location
          ? null
          : {
              type: "uploaded_file",
              id: upload.location.id,
              fileName: upload.fileName,
              mimeType: upload.mimeType,
              size: upload.size,
              path: upload.location.path,
            },
      error,
    },
  };
}

function formatGiB(bytes: number): string {
  const gib = bytes / (1024 * 1024 * 1024);
  return `${Number.isInteger(gib) ? gib : gib.toFixed(1)} GB`;
}

// lstat, not stat: the receipt must describe the path itself, not whatever a link points to.
async function assertUploadedFileMatches(location: UploadFile, size: number): Promise<void> {
  const stats = await lstat(location.path).catch(() => null);
  if (!stats) throw new Error("Uploaded file is missing on disk.");
  if (!stats.isFile()) throw new Error("Uploaded file is not a regular file.");
  if (stats.size !== size) {
    throw new Error(`Uploaded file size mismatch: expected ${size}, found ${stats.size} on disk.`);
  }
}
