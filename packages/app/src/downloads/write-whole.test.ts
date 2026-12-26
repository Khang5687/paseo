import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { writeWhole, type WholeFileSource, type WholeFileTarget } from "./write-whole";

function sourceOf(bytes: Uint8Array) {
  let closed = false;
  const source: WholeFileSource = {
    size: bytes.byteLength,
    open: () => {
      let position = 0;
      return {
        readBytes: (length) => {
          const chunk = bytes.slice(position, position + length);
          position += chunk.byteLength;
          return chunk;
        },
        close: () => {
          closed = true;
        },
      };
    },
  };
  return { source, isClosed: () => closed };
}

/** A new, empty document in a picked folder. `accept` says how much of a write it keeps. */
function emptyDocument(accept: (bytes: Uint8Array) => Uint8Array = (bytes) => bytes) {
  let content: Uint8Array | null = new Uint8Array();
  const target: WholeFileTarget = {
    get size() {
      return content?.byteLength ?? null;
    },
    write: (bytes) => {
      const kept = accept(bytes);
      const next = new Uint8Array((content?.byteLength ?? 0) + kept.byteLength);
      next.set(content ?? new Uint8Array());
      next.set(kept, content?.byteLength ?? 0);
      content = next;
    },
    delete: () => {
      content = null;
    },
  };
  return { target, read: () => content };
}

const MB = 1024 * 1024;
const patterned = (size: number) => new Uint8Array(size).map((_, index) => (index * 31) % 251);

describe("writeWhole", () => {
  it.each([0, 1, 1024, MB, 2 * MB + 7])("lands all %i bytes", async (size) => {
    const bytes = patterned(size);
    const { source, isClosed } = sourceOf(bytes);
    const document = emptyDocument();

    await writeWhole(source, document.target);

    expect(Buffer.compare(document.read()!, bytes)).toBe(0);
    expect(isClosed()).toBe(true);
  });

  it("fails and leaves no empty file when the folder keeps nothing", async () => {
    const document = emptyDocument(() => new Uint8Array());

    await expect(writeWhole(sourceOf(patterned(1024)).source, document.target)).rejects.toThrow(
      i18n.t("downloads.notWhole"),
    );
    expect(document.read()).toBeNull();
  });

  it("fails with the folder's own reason and leaves no cut file when it fills up", async () => {
    let writes = 0;
    const document = emptyDocument((bytes) => {
      writes += 1;
      if (writes === 2) throw new Error("No space left on device");
      return bytes;
    });
    const { source, isClosed } = sourceOf(patterned(3 * MB));

    await expect(writeWhole(source, document.target)).rejects.toThrow("No space left on device");
    expect(document.read()).toBeNull();
    expect(isClosed()).toBe(true);
  });
});
