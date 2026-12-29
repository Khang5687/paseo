import { describe, expect, it } from "vitest";
import { BLOCK_BYTES, HostFile, HostFileChangedError, type HostFileOptions } from "./host-file";

const MB = 1024 * 1024;

function byteAt(position: number): number {
  return (position * 31 + (position >> 16)) % 256;
}

/** A host whose reads take `msPerRead` on a clock of its own, one after another as on one link. */
function createHost(size: number, options: Partial<HostFileOptions> & { msPerRead?: number } = {}) {
  const { msPerRead = 10, ...overrides } = options;
  const reads: { offset: number; length: number }[] = [];
  const waits: number[] = [];
  let clock = 0;
  let link: Promise<unknown> = Promise.resolve();
  const file = new HostFile({
    size,
    readPart(offset, length) {
      reads.push({ offset, length });
      const read = link.then(() => {
        clock += msPerRead;
        return Uint8Array.from({ length }, (_, index) => byteAt(offset + index));
      });
      link = read;
      return read;
    },
    canRetry: () => true,
    now: () => clock,
    async wait(ms) {
      waits.push(ms);
    },
    ...overrides,
  });
  return { file, reads, waits, requested: () => reads.reduce((sum, read) => sum + read.length, 0) };
}

async function readAll(file: HostFile, start: number, end: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(end - start);
  let position = 0;
  for await (const chunk of file.stream(start, end)) {
    bytes.set(chunk, position);
    position += chunk.byteLength;
  }
  expect(position).toBe(end - start);
  return bytes;
}

function wrongByte(bytes: Uint8Array, start: number): number {
  return bytes.findIndex((byte, index) => byte !== byteAt(start + index));
}

describe("HostFile", () => {
  it.each([
    [0, 1],
    [0, 3 * MB + 17],
    [BLOCK_BYTES - 1, BLOCK_BYTES + 1],
    [BLOCK_BYTES, 2 * BLOCK_BYTES],
    [1_234_567, 2_345_678],
    [3 * MB + 16, 3 * MB + 17],
  ])("streams the bytes from %i to %i, each asked for once", async (start, end) => {
    const { file, reads } = createHost(3 * MB + 17);
    expect(wrongByte(await readAll(file, start, end), start)).toBe(-1);
    let readTo = 0;
    for (const { offset, length } of reads.toSorted((a, b) => a.offset - b.offset)) {
      expect(offset).toBeGreaterThanOrEqual(readTo);
      readTo = offset + length;
    }
  });

  it("asks for little more than the player takes", async () => {
    const { file, requested } = createHost(200 * MB);
    const chunks = file.stream(0, 200 * MB);
    let taken = 0;
    while (taken < 2 * MB) taken += (await chunks.next()).value!.byteLength;
    expect(requested()).toBeLessThan(taken + 2 * MB);
  });

  it("starts a jump at the new place at once", async () => {
    const { file, reads } = createHost(200 * MB);
    const first = file.stream(0, 200 * MB);
    await first.next();
    await first.return(undefined);
    const before = reads.length;
    await file.stream(100 * MB, 200 * MB).next();
    expect(reads[before]?.offset).toBe(100 * MB);
  });

  it("uses big pieces on a fast link and small ones on a slow link", async () => {
    const fast = createHost(20 * MB, { msPerRead: 20 });
    await readAll(fast.file, 0, 20 * MB);
    expect(Math.max(...fast.reads.map((read) => read.length))).toBe(8 * BLOCK_BYTES);

    const slow = createHost(4 * MB, { msPerRead: 2000 });
    await readAll(slow.file, 0, 4 * MB);
    expect(Math.max(...slow.reads.map((read) => read.length))).toBe(BLOCK_BYTES);
  });

  it("serves a part it already has without asking again", async () => {
    const { file, reads } = createHost(10 * MB);
    await readAll(file, 0, 2 * MB);
    const before = reads.length;
    await readAll(file, MB, 2 * MB);
    expect(reads.length).toBe(before);
  });

  it("goes on after the connection was lost", async () => {
    let failures = 3;
    const { file, waits } = createHost(MB, {
      async readPart(offset, length) {
        if (failures-- > 0) throw new Error("Connection lost");
        return Uint8Array.from({ length }, (_, index) => byteAt(offset + index));
      },
    });
    expect(wrongByte(await readAll(file, 0, MB), 0)).toBe(-1);
    expect(waits.length).toBe(3);
  });

  it("stops at once when the host refuses or has another version", async () => {
    let asked = 0;
    const refused = createHost(BLOCK_BYTES, {
      async readPart() {
        asked += 1;
        throw new Error("Access denied");
      },
      canRetry: () => false,
    });
    await expect(readAll(refused.file, 0, BLOCK_BYTES)).rejects.toThrow("Access denied");
    expect(asked).toBe(1);

    const shrunk = createHost(BLOCK_BYTES, {
      readPart: async () => new Uint8Array(5),
      canRetry: () => false,
    });
    await expect(readAll(shrunk.file, 0, BLOCK_BYTES)).rejects.toBeInstanceOf(HostFileChangedError);
  });

  it("asks for nothing more once it is closed", async () => {
    const { file, reads } = createHost(10 * MB);
    const chunks = file.stream(0, 10 * MB);
    await chunks.next();
    file.close();
    const before = reads.length;
    await expect(
      (async () => {
        for await (const _chunk of chunks) {
          // Blocks on their way may still come; nothing follows them.
        }
      })(),
    ).rejects.toThrow("The file is closed.");
    expect(reads.length).toBe(before);
  });

  it("hands over a small file once, when all of it has come, in any order", async () => {
    const whole: Uint8Array[] = [];
    const size = 5 * BLOCK_BYTES + 3;
    const { file } = createHost(size, {
      onWhole: (bytes) => void whole.push(bytes),
      keepWholeBytes: size,
    });
    await readAll(file, 4 * BLOCK_BYTES, size);
    expect(whole).toEqual([]);
    await readAll(file, 0, size);
    await readAll(file, 0, size);
    expect(whole.length).toBe(1);
    expect(whole[0]?.byteLength).toBe(size);
    expect(wrongByte(whole[0]!, 0)).toBe(-1);

    const tooBig = createHost(size, {
      onWhole: (bytes) => void whole.push(bytes),
      keepWholeBytes: size - 1,
    });
    await readAll(tooBig.file, 0, size);
    expect(whole.length).toBe(1);
  });

  it("hands over a whole file that is bigger than what it keeps of others", async () => {
    const size = 40 * MB;
    let kept = 0;
    const { file } = createHost(size, {
      readPart: async (_offset, length) => new Uint8Array(length),
      onWhole: (bytes) => (kept = bytes.byteLength),
      keepWholeBytes: size,
    });
    for await (const chunk of file.stream(0, size)) expect(chunk.byteLength).toBeGreaterThan(0);
    expect(kept).toBe(size);
  });
});
