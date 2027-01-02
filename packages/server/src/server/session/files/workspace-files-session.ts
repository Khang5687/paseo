import path from "node:path";
import type pino from "pino";
import type { SessionDelivery } from "../owned-subscriptions/index.js";
import type { FileVersion } from "@getpaseo/protocol/messages";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import {
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import type {
  DirectorySubscribeRequest,
  FileDownloadTokenRequest,
  FileEntryCreateRequest,
  FileEntryDeleteRequest,
  FileEntryDuplicateRequest,
  FileEntryRenameRequest,
  FileExplorerRequest,
  FileGetSmallCopyRequest,
  FileUploadRequest,
  FileSubscribeRequest,
  FileUnsubscribeRequest,
  FileWriteRequest,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "../../messages.js";
import { FileUploadStore } from "../../file-upload/index.js";
import type { DownloadTokenStore } from "../../file-download/token-store.js";
import {
  createExplorerEntry,
  deleteExplorerEntry,
  duplicateExplorerEntry,
  getDownloadableFileInfo,
  getExplorerFileVersion,
  listDirectoryEntries,
  readExplorerFile,
  renameExplorerEntry,
  resolveExplorerFilePath,
  streamExplorerFile,
  writeExplorerFile,
  type FileRange,
} from "../../file-explorer/service.js";
import {
  SmallCopyOvertakenError,
  SmallCopyTakenError,
  type CopySource,
  type SmallCopies,
} from "../../small-copies/index.js";
import type { FileObserver } from "../../file-explorer/observer.js";
import {
  workspaceDirectoryObserver,
  type DirectoryObserver,
  type DirectorySubscription,
} from "../../file-explorer/directory-observer.js";
import { getProjectIcon } from "../../../utils/project-icon.js";
import { DAEMON_STATE_ACCESS_MESSAGE, type DaemonStateGuard } from "../../daemon-state-guard.js";

/**
 * What a workspace file-access request reaches outside its own domain: the
 * outbound message channel (text + binary). `hasBinaryChannel` gates the
 * binary file-explorer transfer path the same way the terminal subsystem does
 * — old clients without a binary channel fall back to inline JSON file content.
 */
export interface WorkspaceFilesSessionHost {
  emit(msg: SessionOutboundMessage, source?: object): void;
  emitBinary(frame: Uint8Array, source?: object): Promise<void>;
  hasBinaryChannel(): boolean;
  retainWorkspaceDemand(key: string, cwd: string): () => void;
  isFilePathAllowed?(cwd: string, relativePath?: string): boolean;
}

export interface WorkspaceFilesSessionOptions {
  host: WorkspaceFilesSessionHost;
  downloadTokenStore: DownloadTokenStore;
  paseoHome: string;
  daemonState: DaemonStateGuard;
  logger: pino.Logger;
  fileObserver: FileObserver;
  directoryObserver?: DirectoryObserver;
  smallCopies?: SmallCopies;
}

/** What a binary transfer says about the bytes it brings. */
interface SentFile {
  mimeType: string;
  size: number;
  encoding: "utf-8" | "binary";
  modifiedAt: string;
  revision: string;
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
}

/**
 * A client's workspace file-access surface: browsing directories, reading file
 * contents (inline JSON or binary frames), receiving uploads, issuing download
 * tokens, and reading project icons. It owns the upload store and reaches no
 * workspace-git, registry, or subscription state — file I/O scoped to a cwd is
 * the whole concern. Every request is refused when its path resolves into the
 * daemon's own state, whatever cwd the client names.
 */
export class WorkspaceFilesSession {
  private readonly host: WorkspaceFilesSessionHost;
  private readonly downloadTokenStore: DownloadTokenStore;
  private readonly logger: pino.Logger;
  private readonly fileUploads: FileUploadStore;
  private readonly fileObserver: FileObserver;
  private readonly directoryObserver: DirectoryObserver;
  private readonly daemonState: DaemonStateGuard;
  private readonly smallCopies: SmallCopies | undefined;

  constructor(options: WorkspaceFilesSessionOptions) {
    this.host = options.host;
    this.downloadTokenStore = options.downloadTokenStore;
    this.logger = options.logger;
    this.fileUploads = new FileUploadStore({ paseoHome: options.paseoHome });
    this.fileObserver = options.fileObserver;
    this.directoryObserver = options.directoryObserver ?? workspaceDirectoryObserver;
    this.daemonState = options.daemonState;
    this.smallCopies = options.smallCopies;
  }

  private reachesDaemonState(cwd: string, relativePath: string): boolean {
    return this.daemonState.reachesDaemonState({ cwd, relativePath });
  }

  private assertOutsideDaemonState(cwd: string, relativePath: string): void {
    if (this.reachesDaemonState(cwd, relativePath)) throw new Error(DAEMON_STATE_ACCESS_MESSAGE);
  }

  async handleFileSubscribeRequest(
    request: FileSubscribeRequest,
    ownership: SessionDelivery,
  ): Promise<void> {
    let bootstrap: ReturnType<FileObserver["subscribe"]> | undefined;
    let releaseDemand: (() => void) | undefined;
    const owner = ownership.begin(
      "files",
      request.subscriptionId,
      async () => {
        releaseDemand?.();
        await bootstrap?.then(
          (subscription) => subscription.unsubscribe(),
          () => undefined,
        );
      },
      `file:${request.subscriptionId}`,
      this.host.isFilePathAllowed
        ? { allow: () => this.host.isFilePathAllowed!(request.cwd, request.path) }
        : undefined,
    );
    if (!owner.signal.aborted) {
      releaseDemand = this.host.retainWorkspaceDemand(`file:${owner.id}`, request.cwd);
    }
    let ready = false;
    let pending: FileVersion | null = null;
    const emitVersion = (version: FileVersion) =>
      owner.emit({
        type: "fs.file.update",
        payload: { subscriptionId: owner.responseId, version },
      });
    try {
      this.assertOutsideDaemonState(request.cwd, request.path);
      bootstrap = this.fileObserver.subscribe(
        { cwd: request.cwd, path: request.path },
        (version) => {
          if (owner.signal.aborted) return;
          if (ready) emitVersion(version);
          else pending = version;
        },
      );
      const subscription = await bootstrap;
      if (owner.signal.aborted) {
        subscription.unsubscribe();
        return;
      }
      this.host.emit({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: owner.responseId,
          initial: subscription.initial,
          requestId: request.requestId,
        },
      });
      ready = true;
      if (pending) emitVersion(pending);
    } catch (error) {
      await owner.release();
      this.host.emit({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: owner.responseId,
          initial: {
            status: "error",
            cwd: request.cwd,
            path: request.path,
            error: getErrorMessage(error),
          },
          requestId: request.requestId,
        },
      });
    }
  }

  async handleDirectorySubscribeRequest(
    request: DirectorySubscribeRequest,
    ownership: SessionDelivery,
  ): Promise<void> {
    let bootstrap: Promise<DirectorySubscription> | undefined;
    const owner = ownership.begin(
      "files",
      undefined,
      async () => {
        await bootstrap?.then(
          (subscription) => subscription.unsubscribe(),
          () => undefined,
        );
      },
      `directory:${request.requestId}`,
    );
    let ready = false;
    let pending = false;
    const emitUpdate = () =>
      owner.emit({
        type: "fs.directory.update",
        payload: { subscriptionId: owner.responseId, cwd: request.cwd, path: request.path },
      });
    const respond = (error: string | null) =>
      this.host.emit({
        type: "fs.directory.subscribe.response",
        payload: {
          subscriptionId: owner.responseId,
          cwd: request.cwd,
          path: request.path,
          error,
          requestId: request.requestId,
        },
      });
    try {
      this.assertOutsideDaemonState(request.cwd, request.path);
      bootstrap = this.directoryObserver.subscribe({ cwd: request.cwd, path: request.path }, () => {
        if (owner.signal.aborted) return;
        if (ready) emitUpdate();
        else pending = true;
      });
      const subscription = await bootstrap;
      if (owner.signal.aborted) {
        subscription.unsubscribe();
        return;
      }
      respond(null);
      ready = true;
      if (pending) emitUpdate();
    } catch (error) {
      await owner.release();
      respond(getErrorMessage(error));
    }
  }

  async handleFileUnsubscribeRequest(
    request: FileUnsubscribeRequest,
    ownership: SessionDelivery,
  ): Promise<void> {
    await ownership.release(request.subscriptionId);
    this.host.emit({
      type: "fs.file.unsubscribe.response",
      payload: { subscriptionId: request.subscriptionId, requestId: request.requestId },
    });
  }

  async handleFileWriteRequest(request: FileWriteRequest): Promise<void> {
    const result = this.reachesDaemonState(request.cwd, request.path)
      ? ({ status: "error", error: DAEMON_STATE_ACCESS_MESSAGE } as const)
      : await writeExplorerFile({
          root: request.cwd,
          relativePath: request.path,
          content: request.content,
          contentEncoding: request.contentEncoding,
          expectedModifiedAt: request.expectedModifiedAt,
          expectedRevision: request.expectedRevision,
        });
    this.host.emit({
      type: "fs.file.write.response",
      payload: { result, requestId: request.requestId },
    });
  }

  async handleFileEntryCreateRequest(request: FileEntryCreateRequest): Promise<void> {
    const targetPath = path.join(request.parentPath, request.name);
    const result =
      this.reachesDaemonState(request.cwd, request.parentPath) ||
      this.reachesDaemonState(request.cwd, targetPath)
        ? DAEMON_STATE_REFUSAL
        : await createExplorerEntry({
            root: request.cwd,
            parentPath: request.parentPath,
            name: request.name,
            kind: request.kind,
          });
    this.host.emit({
      type: "fs.entry.create.response",
      payload: {
        cwd: request.cwd,
        parentPath: request.parentPath,
        path: result.status === "ok" ? result.path : null,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileEntryRenameRequest(request: FileEntryRenameRequest): Promise<void> {
    const renamedPath = path.join(path.dirname(request.path), request.name);
    const result =
      this.reachesDaemonState(request.cwd, request.path) ||
      this.reachesDaemonState(request.cwd, renamedPath)
        ? DAEMON_STATE_REFUSAL
        : await renameExplorerEntry({
            root: request.cwd,
            relativePath: request.path,
            name: request.name,
          });
    this.host.emit({
      type: "fs.entry.rename.response",
      payload: {
        cwd: request.cwd,
        path: request.path,
        renamedPath: result.status === "ok" ? result.path : null,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileEntryDuplicateRequest(request: FileEntryDuplicateRequest): Promise<void> {
    const result = this.reachesDaemonState(request.cwd, request.path)
      ? DAEMON_STATE_REFUSAL
      : await duplicateExplorerEntry({
          root: request.cwd,
          relativePath: request.path,
        });
    this.host.emit({
      type: "fs.entry.duplicate.response",
      payload: {
        cwd: request.cwd,
        path: request.path,
        duplicatedPath: result.status === "ok" ? result.path : null,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileEntryDeleteRequest(request: FileEntryDeleteRequest): Promise<void> {
    const result = this.reachesDaemonState(request.cwd, request.path)
      ? DAEMON_STATE_REFUSAL
      : await deleteExplorerEntry({
          root: request.cwd,
          relativePath: request.path,
        });
    this.host.emit({
      type: "fs.entry.delete.response",
      payload: {
        cwd: request.cwd,
        path: request.path,
        success: result.status === "ok",
        error: result.status === "ok" ? null : result.error,
        requestId: request.requestId,
      },
    });
  }

  async handleFileExplorerRequest(request: FileExplorerRequest, source?: object): Promise<void> {
    const { cwd: workspaceCwd, path: requestedPath = ".", mode, requestId } = request;
    const cwd = workspaceCwd.trim();
    if (!cwd) {
      this.host.emit(
        {
          type: "file_explorer_response",
          payload: {
            cwd: workspaceCwd,
            path: requestedPath,
            mode,
            directory: null,
            file: null,
            error: "cwd is required",
            requestId,
          },
        },
        source,
      );
      return;
    }

    try {
      this.assertOutsideDaemonState(cwd, requestedPath);
      if (mode === "list") {
        const listed = await listDirectoryEntries({
          root: cwd,
          relativePath: requestedPath,
        });
        const directory = {
          ...listed,
          entries: listed.entries.filter((entry) => !this.reachesDaemonState(cwd, entry.path)),
        };

        this.host.emit(
          {
            type: "file_explorer_response",
            payload: {
              cwd,
              path: directory.path,
              mode,
              directory,
              file: null,
              error: null,
              requestId,
            },
          },
          source,
        );
        return;
      }

      if (request.ifRevision) {
        const version = await getExplorerFileVersion({
          root: cwd,
          relativePath: requestedPath,
        });
        if (version.status === "ready") {
          if (request.maxBytes && version.size > request.maxBytes) {
            throw new Error("File is too large to display");
          }
          if (version.revision === request.ifRevision) {
            this.host.emit(
              {
                type: "file_explorer_response",
                payload: {
                  cwd,
                  path: version.path,
                  mode,
                  directory: null,
                  file: null,
                  error: null,
                  requestId,
                  notModified: true,
                  revision: version.revision,
                  modifiedAt: version.modifiedAt,
                  size: version.size,
                  mimeType: version.mimeType,
                  kind: version.kind,
                },
              },
              source,
            );
            return;
          }
        }
      } else if (request.maxBytes) {
        const file = await getDownloadableFileInfo({ root: cwd, relativePath: requestedPath });
        if (file.size > request.maxBytes) {
          throw new Error("File is too large to display");
        }
      }
      const { range, smallCopy } = request;
      const binary = request.acceptBinary && this.host.hasBinaryChannel();
      if ((range || smallCopy) && !binary) {
        throw new Error("A part of a file needs the binary channel");
      }
      if (smallCopy) {
        const part = await this.readSmallCopy({ cwd, path: requestedPath, range, ...smallCopy });
        await this.sendFile(part, requestId, source);
      } else if (binary) {
        await streamExplorerFile({ root: cwd, relativePath: requestedPath, range }, (file) =>
          this.sendFile(file, requestId, source),
        );
      } else {
        const file = await readExplorerFile({
          root: cwd,
          relativePath: requestedPath,
        });

        this.host.emit(
          {
            type: "file_explorer_response",
            payload: {
              cwd,
              path: file.path,
              mode,
              directory: null,
              file,
              error: null,
              requestId,
            },
          },
          source,
        );
      }
    } catch (error) {
      // The player goes on with the original, or with the part it jumped to.
      const isExpected =
        error instanceof SmallCopyTakenError || error instanceof SmallCopyOvertakenError;
      this.logger[isExpected ? "debug" : "error"](
        { err: error, cwd, path: requestedPath },
        `Failed to fulfill file explorer request for workspace ${cwd}`,
      );
      this.host.emit(
        {
          type: "file_explorer_response",
          payload: {
            cwd,
            path: requestedPath,
            mode,
            directory: null,
            file: null,
            error: getErrorMessage(error),
            requestId,
          },
        },
        source,
      );
    }
  }

  private async sendFile(file: SentFile, requestId: string, source?: object): Promise<void> {
    await this.host.emitBinary(
      encodeFileTransferFrame({
        opcode: FileTransferOpcode.FileBegin,
        requestId,
        metadata: {
          mime: file.mimeType,
          size: file.size,
          encoding: file.encoding,
          modifiedAt: file.modifiedAt,
          revision: file.revision,
        },
      }),
      source,
    );
    for await (const chunk of file.chunks) {
      await this.host.emitBinary(
        encodeFileTransferFrame({
          opcode: FileTransferOpcode.FileChunk,
          requestId,
          payload: chunk,
        }),
        source,
      );
    }
    await this.host.emitBinary(
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId }),
      source,
    );
  }

  async handleFileGetSmallCopyRequest(request: FileGetSmallCopyRequest): Promise<void> {
    const { cwd, path: requestedPath, requestId } = request;
    let copy: { durationSeconds: number } | null = null;
    let failure: string | null = null;
    try {
      this.assertOutsideDaemonState(cwd, requestedPath);
      const video = await this.findVideo(cwd, requestedPath);
      copy = (await this.smallCopies?.describe(video)) ?? null;
    } catch (error) {
      failure = getErrorMessage(error);
    }
    this.host.emit({
      type: "fs.file.get_small_copy.response",
      payload: { copy, error: failure, requestId },
    });
  }

  /** A part past the end of the piece is empty, so a reader finds the end without knowing the size. */
  private async readSmallCopy(input: {
    cwd: string;
    path: string;
    piece: number;
    viewing: string;
    range?: FileRange;
  }): Promise<SentFile> {
    if (!this.smallCopies) throw new Error("This host makes no small copies.");
    const video = await this.findVideo(input.cwd, input.path);
    const piece = await this.smallCopies.readPiece(video, input.piece, input.viewing);
    const { offset, length } = input.range ?? { offset: 0, length: piece.byteLength };
    const part = piece.subarray(offset, offset + length);
    return {
      mimeType: "video/mp2t",
      size: part.byteLength,
      encoding: "binary",
      modifiedAt: video.modifiedAt,
      revision: video.revision,
      chunks: part.byteLength > 0 ? [part] : [],
    };
  }

  private async findVideo(
    cwd: string,
    relativePath: string,
  ): Promise<CopySource & { modifiedAt: string }> {
    const target = { root: cwd, relativePath };
    const version = await getExplorerFileVersion(target);
    if (version.status !== "ready") throw new Error("File unavailable.");
    if (!version.mimeType?.startsWith("video/")) throw new Error("This file is not a video.");
    const { revision, size, modifiedAt } = version;
    return { file: await resolveExplorerFilePath(target), revision, size, modifiedAt };
  }

  handleFileUploadRequest(request: FileUploadRequest, ownership: SessionDelivery): void {
    let cancel: (() => Promise<void>) | undefined;
    const operation = ownership.operation(
      (message) =>
        message.type === "file.upload.response" && message.payload.requestId === request.requestId,
      () => cancel?.(),
    );
    cancel = this.fileUploads.beginUpload(request, operation.source, (response) => {
      if (response) operation.emit(response);
      void operation
        .release()
        .catch((error) => this.logger.error({ err: error }, "Upload cleanup failed"));
    });
  }

  async handleFileTransferFrame(frame: FileTransferFrame, source: object): Promise<void> {
    await this.fileUploads.receiveFrame(frame, source);
  }

  async handleProjectIconRequest(
    request: Extract<SessionInboundMessage, { type: "project_icon_request" }>,
  ): Promise<void> {
    const { cwd: workspaceCwd, requestId } = request;
    const cwd = workspaceCwd.trim();
    if (!cwd) {
      this.host.emit({
        type: "project_icon_response",
        payload: {
          cwd: workspaceCwd,
          icon: null,
          error: "cwd is required",
          requestId,
        },
      });
      return;
    }

    try {
      this.assertOutsideDaemonState(cwd, ".");
      const icon = await getProjectIcon(cwd, { daemonState: this.daemonState });
      this.host.emit({
        type: "project_icon_response",
        payload: {
          cwd,
          icon,
          error: null,
          requestId,
        },
      });
    } catch (error) {
      this.host.emit({
        type: "project_icon_response",
        payload: {
          cwd,
          icon: null,
          error: getErrorMessage(error),
          requestId,
        },
      });
    }
  }

  async handleFileDownloadTokenRequest(request: FileDownloadTokenRequest): Promise<void> {
    const { cwd: workspaceCwd, path: requestedPath, requestId } = request;
    const cwd = workspaceCwd.trim();
    if (!cwd) {
      this.host.emit({
        type: "file_download_token_response",
        payload: {
          cwd: workspaceCwd,
          path: requestedPath,
          token: null,
          fileName: null,
          mimeType: null,
          size: null,
          error: "cwd is required",
          requestId,
        },
      });
      return;
    }

    this.logger.debug(
      { cwd, path: requestedPath },
      `Handling file download token request for workspace ${cwd} (${requestedPath})`,
    );

    try {
      this.assertOutsideDaemonState(cwd, requestedPath);
      const info = await getDownloadableFileInfo({
        root: cwd,
        relativePath: requestedPath,
      });

      const entry = this.downloadTokenStore.issueToken({
        path: info.path,
        absolutePath: info.absolutePath,
        fileName: info.fileName,
        mimeType: info.mimeType,
        size: info.size,
        ...(this.host.isFilePathAllowed
          ? { isAllowed: () => this.host.isFilePathAllowed!(info.absolutePath) }
          : {}),
      });

      this.host.emit({
        type: "file_download_token_response",
        payload: {
          cwd,
          path: info.path,
          token: entry.token,
          fileName: entry.fileName,
          mimeType: entry.mimeType,
          size: entry.size,
          error: null,
          requestId,
        },
      });
    } catch (error) {
      this.logger.error(
        { err: error, cwd, path: requestedPath },
        `Failed to issue download token for workspace ${cwd}`,
      );
      this.host.emit({
        type: "file_download_token_response",
        payload: {
          cwd,
          path: requestedPath,
          token: null,
          fileName: null,
          mimeType: null,
          size: null,
          error: getErrorMessage(error),
          requestId,
        },
      });
    }
  }
}

const DAEMON_STATE_REFUSAL = { status: "error", error: DAEMON_STATE_ACCESS_MESSAGE } as const;
