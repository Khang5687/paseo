import { describe, expect, it } from "vitest";
import { createTestAttachmentFileSystem } from "@/attachments/test-attachment-file-system";
import { readUploadSourceBytes } from "@/attachments/upload-source";
import { uploadSourceFromDesktopPath } from "./desktop-upload-source.gpui";

describe("uploadSourceFromDesktopPath (GPUI)", () => {
  it("reads local filesystem bytes directly without Electron IPC", async () => {
    const fs = createTestAttachmentFileSystem();
    const expected = new Uint8Array([104, 101, 108, 108, 111]);
    fs.setFile("file:///Users/mo/Desktop/report.txt", expected);

    const source = await uploadSourceFromDesktopPath("/Users/mo/Desktop/report.txt", fs);

    expect(source.size).toBe(5);
    expect(await source.read(1, 3)).toEqual(new Uint8Array([101, 108, 108]));
    expect(await readUploadSourceBytes(source)).toEqual(expected);
  });

  it("rejects missing files", async () => {
    const fs = createTestAttachmentFileSystem();

    await expect(uploadSourceFromDesktopPath("/Users/mo/Desktop/missing.txt", fs)).rejects.toThrow(
      /does not exist/i,
    );
  });

  it("rejects directories instead of attempting to read them as files", async () => {
    const fs = createTestAttachmentFileSystem();
    fs.setDirectory("file:///Users/mo/Desktop/project");

    await expect(uploadSourceFromDesktopPath("/Users/mo/Desktop/project", fs)).rejects.toThrow(
      /directory/i,
    );
  });

  it("knows the size of a file before reading its bytes into memory", async () => {
    const fs = createTestAttachmentFileSystem();
    let didReadBytes = false;
    const hugeFs = {
      ...fs,
      async getInfo() {
        return { exists: true as const, isDirectory: false, size: 1024 ** 3 };
      },
      async readBytes() {
        didReadBytes = true;
        return new Uint8Array();
      },
    };

    expect((await uploadSourceFromDesktopPath("/Users/mo/Desktop/huge.bin", hugeFs)).size).toBe(
      1024 ** 3,
    );
    expect(didReadBytes).toBe(false);
  });
});
