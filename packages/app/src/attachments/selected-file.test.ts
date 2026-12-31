import { describe, expect, it } from "vitest";
import { selectedFileFromDesktopPath } from "./selected-file";
import { uploadSourceFromBytes } from "./upload-source";

describe("a file picked by desktop path", () => {
  it("is named by its last segment and opened only when asked", async () => {
    const opened: string[] = [];
    const path = "C:\\Users\\Jo\\config.json";
    const file = selectedFileFromDesktopPath(path, async (openPath) => {
      opened.push(openPath);
      return uploadSourceFromBytes(new Uint8Array([1, 2]));
    });
    expect(opened).toEqual([]);

    const source = await file.openSource();

    expect({ fileName: file.fileName, mimeType: file.mimeType, size: source.size }).toEqual({
      fileName: "config.json",
      mimeType: "application/octet-stream",
      size: 2,
    });
    expect(opened).toEqual([path]);
  });
});
