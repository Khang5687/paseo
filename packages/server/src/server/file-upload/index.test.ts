import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  decodeFileTransferFrame,
  encodeFileTransferFrame,
  FileTransferOpcode,
  type FileTransferFrame,
} from "@getpaseo/protocol/binary-frames/index";
import { FileUploadStore, MAX_UPLOAD_BYTES, MIN_FREE_DISK_BYTES_AFTER_UPLOAD } from "./index.js";

const GIB = 1024 * 1024 * 1024;

const tempDirs: string[] = [];

describe("file uploads", () => {
  afterEach(() => {
    vi.useRealTimers();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stores chunked upload bytes and returns an uploaded-file attachment", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-upload",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-upload"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", "hello"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-upload", " world"))).resolves.toBeNull();

    const path = uploadedPath(paseoHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-upload"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-upload",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });

  it("puts every upload in today's folder under its real name", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    const file = await uploadNamed(uploads, "clip.mp4");

    const day = readdirSync(join(paseoHome, "uploads"));
    expect(day).toHaveLength(1);
    expect(day[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(file?.path).toBe(join(paseoHome, "uploads", day[0], "clip.mp4"));
    expect(file?.id).toBe(`${day[0]}/clip.mp4`);
  });

  it("numbers a repeated name instead of overwriting the earlier file", async () => {
    const uploads = new FileUploadStore({ paseoHome: makePaseoHome() });

    const first = await uploadNamed(uploads, "shot.png");
    const second = await uploadNamed(uploads, "shot.png");
    const third = await uploadNamed(uploads, "shot.png");

    expect([first, second, third].map((file) => basename(file!.path))).toEqual([
      "shot.png",
      "shot-2.png",
      "shot-3.png",
    ]);
    expect(second?.fileName).toBe("shot-2.png");
    expect(readFileSync(first!.path, "utf8")).toBe("hello world");
  });

  it("cancels an unfinished upload without touching other files in the folder", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });
    const kept = await uploadNamed(uploads, "kept.txt");

    const cancel = uploads.beginUpload({
      type: "file.upload.request",
      fileName: "half.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-cancel",
    });
    await uploads.receiveFrame(uploadBegins("req-cancel"));
    await uploads.receiveFrame(uploadChunk("req-cancel", "hello"));
    const half = uploadedPath(paseoHome, "half.txt");
    await cancel();

    expect(existsSync(half)).toBe(false);
    expect(readFileSync(kept!.path, "utf8")).toBe("hello world");
  });

  it("removes the day folder when the cancelled upload was its only file", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    const cancel = uploads.beginUpload({
      type: "file.upload.request",
      fileName: "half.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-cancel-only",
    });
    await uploads.receiveFrame(uploadBegins("req-cancel-only"));
    await cancel();

    expect(readdirSync(join(paseoHome, "uploads"))).toEqual([]);
  });

  it("keeps file-copy uploads in their own folder", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    const file = await uploadNamed(uploads, ".paseo-file-copy");

    expect(file?.id).toMatch(/^upload_[0-9a-f-]{36}$/);
    expect(dirname(file!.path)).toBe(join(paseoHome, "uploads", file!.id));
  });

  it("keeps the original file name for non-ASCII and punctuated names", async () => {
    const uploads = new FileUploadStore({ paseoHome: makePaseoHome() });

    for (const fileName of [
      "2026年9月绩效计划表.xlsx",
      "테스트 파일 (1).xlsx",
      "résumé [final] & notes, v2.pdf",
      "cafe\u0301 हिंदी.txt",
    ]) {
      const file = await uploadNamed(uploads, fileName);
      expect(file?.fileName).toBe(fileName);
      expect(basename(file!.path)).toBe(fileName);
      expect(readFileSync(file!.path, "utf8")).toBe("hello world");
    }
  });

  it("replaces path separators, control characters, and characters Windows rejects", async () => {
    const uploads = new FileUploadStore({ paseoHome: makePaseoHome() });

    await expect(uploadNamed(uploads, "../../etc/passwd")).resolves.toMatchObject({
      fileName: "passwd",
    });
    const backslashed = await uploadNamed(uploads, "dir\\name.txt");
    expect(backslashed?.fileName).not.toContain("\\");
    expect(backslashed?.fileName).toMatch(/name\.txt$/);
    await expect(uploadNamed(uploads, 'a<b>:"c|?*.txt')).resolves.toMatchObject({
      fileName: "a_b___c___.txt",
    });
    await expect(uploadNamed(uploads, "line\nbreak.txt")).resolves.toMatchObject({
      fileName: "line_break.txt",
    });
  });

  it("shortens a long non-ASCII name to the file system limit and keeps its extension", async () => {
    const uploads = new FileUploadStore({ paseoHome: makePaseoHome() });

    const file = await uploadNamed(uploads, `${"绩".repeat(100)}.xlsx`);

    expect(file?.fileName).toBe(`${"绩".repeat(83)}.xlsx`);
    expect(Buffer.byteLength(file!.fileName)).toBeLessThanOrEqual(255);
    expect(readFileSync(file!.path, "utf8")).toBe("hello world");
  });

  it("rejects chunks beyond the declared size and removes the partial file", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 5,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-overflow",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-overflow"))).resolves.toBeNull();

    const path = uploadedPath(paseoHome, "notes.txt");
    const uploadDir = dirname(path);
    await expect(uploads.receiveFrame(uploadChunk("req-overflow", "hello!"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-overflow",
        file: null,
        error: "Upload exceeded declared size: expected 5, received 6.",
      },
    });
    expect(existsSync(path)).toBe(false);
    expect(existsSync(uploadDir)).toBe(false);
  });

  it("preserves chunk order when frames arrive before earlier disk writes finish", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-queued",
    });

    const results = await Promise.all([
      uploads.receiveFrame(uploadBegins("req-queued")),
      uploads.receiveFrame(uploadChunk("req-queued", "hello")),
      uploads.receiveFrame(uploadChunk("req-queued", " world")),
      uploads.receiveFrame(uploadEnds("req-queued")),
    ]);

    expect(results.slice(0, 3)).toEqual([null, null, null]);
    expect(results[3]?.payload.error).toBeNull();
    expect(readFileSync(uploadedPath(paseoHome, "notes.txt"), "utf8")).toBe("hello world");
  });

  it("replaces duplicate upload starts without letting the old stale timeout evict the replacement", async () => {
    vi.useFakeTimers();

    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "old.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "old"))).resolves.toBeNull();

    await vi.advanceTimersByTimeAsync(25);
    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "new.txt",
      mimeType: "text/plain",
      size: 3,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-duplicate",
    });
    await vi.advanceTimersByTimeAsync(30);

    await expect(uploads.receiveFrame(uploadBegins("req-duplicate"))).resolves.toBeNull();
    await expect(uploads.receiveFrame(uploadChunk("req-duplicate", "new"))).resolves.toBeNull();
    const path = uploadedPath(paseoHome, "new.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-duplicate"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-duplicate",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "new.txt",
          mimeType: "text/plain",
          size: 3,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("new");
  });

  it("keeps an active upload alive beyond the initial stale timeout", async () => {
    vi.useFakeTimers();

    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome, staleUploadTimeoutMs: 50 });

    uploads.beginUpload({
      type: "file.upload.request",
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 11,
      modifiedAt: "2026-05-02T00:00:00.000Z",
      requestId: "req-slow-active",
    });

    await vi.advanceTimersByTimeAsync(25);
    await expect(uploads.receiveFrame(uploadBegins("req-slow-active"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(uploads.receiveFrame(uploadChunk("req-slow-active", "hello"))).resolves.toBeNull();
    await vi.advanceTimersByTimeAsync(30);
    await expect(
      uploads.receiveFrame(uploadChunk("req-slow-active", " world")),
    ).resolves.toBeNull();

    const path = uploadedPath(paseoHome, "notes.txt");
    await expect(uploads.receiveFrame(uploadEnds("req-slow-active"))).resolves.toEqual({
      type: "file.upload.response",
      payload: {
        requestId: "req-slow-active",
        file: {
          type: "uploaded_file",
          id: expect.any(String),
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 11,
          path,
        },
        error: null,
      },
    });
    expect(readFileSync(path, "utf8")).toBe("hello world");
  });

  it("accepts a 10 GB upload and refuses one byte more", async () => {
    const paseoHome = makePaseoHome();
    const uploads = new FileUploadStore({ paseoHome, freeDiskBytes: async () => 100 * GIB });

    const cancel = uploads.beginUpload(uploadRequest("req-max", MAX_UPLOAD_BYTES));
    await expect(uploads.receiveFrame(uploadBegins("req-max"))).resolves.toBeNull();
    await cancel();

    uploads.beginUpload(uploadRequest("req-over", MAX_UPLOAD_BYTES + 1));
    const refused = await uploads.receiveFrame(uploadBegins("req-over"));
    expect(refused?.payload).toEqual({
      requestId: "req-over",
      file: null,
      error: "big.bin is larger than the host's 10 GB upload limit.",
    });
    expect(readdirSync(join(paseoHome, "uploads"))).toEqual([]);
  });

  it("refuses an upload that would leave under 2 GB free and removes its folder", async () => {
    const paseoHome = makePaseoHome();
    const freeBytes = 3 * GIB;
    const uploads = new FileUploadStore({ paseoHome, freeDiskBytes: async () => freeBytes });
    const largestAllowed = freeBytes - MIN_FREE_DISK_BYTES_AFTER_UPLOAD;

    const cancel = uploads.beginUpload(uploadRequest("req-fits", largestAllowed));
    await expect(uploads.receiveFrame(uploadBegins("req-fits"))).resolves.toBeNull();
    await cancel();

    uploads.beginUpload(uploadRequest("req-full", largestAllowed + 1));
    const refused = await uploads.receiveFrame(uploadBegins("req-full"));
    expect(refused?.payload).toEqual({
      requestId: "req-full",
      file: null,
      error:
        "Not enough disk space on the host for big.bin: 3 GB free, and uploads must leave 2 GB free.",
    });
    expect(readdirSync(join(paseoHome, "uploads"))).toEqual([]);
  });
});

function uploadRequest(requestId: string, size: number) {
  return {
    type: "file.upload.request" as const,
    fileName: "big.bin",
    mimeType: "application/octet-stream",
    size,
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId,
  };
}

let uploadCount = 0;

async function uploadNamed(uploads: FileUploadStore, fileName: string) {
  const requestId = `req-named-${uploadCount++}`;
  uploads.beginUpload({
    type: "file.upload.request",
    fileName,
    mimeType: "text/plain",
    size: 11,
    modifiedAt: "2026-05-02T00:00:00.000Z",
    requestId,
  });
  await uploads.receiveFrame(uploadBegins(requestId));
  await uploads.receiveFrame(uploadChunk(requestId, "hello world"));
  const response = await uploads.receiveFrame(uploadEnds(requestId));
  expect(response?.payload.error).toBeNull();
  return response?.payload.file;
}

function makePaseoHome(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "file-upload-test-")));
  tempDirs.push(root);
  return root;
}

function uploadBegins(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId,
      metadata: {
        mime: "text/plain",
        size: 11,
        encoding: "binary",
        modifiedAt: "2026-05-02T00:00:00.000Z",
        fileName: "notes.txt",
      },
    }),
  );
}

function uploadChunk(requestId: string, text: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileChunk,
      requestId,
      payload: new TextEncoder().encode(text),
    }),
  );
}

function uploadEnds(requestId: string): FileTransferFrame {
  return decodeUploadFrame(
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileEnd,
      requestId,
    }),
  );
}

function decodeUploadFrame(bytes: Uint8Array): FileTransferFrame {
  const frame = decodeFileTransferFrame(bytes);
  if (!frame) {
    throw new Error("Expected file transfer frame");
  }
  return frame;
}

function uploadedPath(paseoHome: string, fileName: string): string {
  const root = join(paseoHome, "uploads");
  const file = readdirSync(root)
    .map((id) => join(root, id, fileName))
    .find((candidate) => existsSync(candidate));
  if (!file) throw new Error(`Upload file ${fileName} is missing`);
  return file;
}
