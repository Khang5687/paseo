import { describe, expect, it } from "vitest";
import { HostFile, HostFileChangedError, type HostFileOptions } from "./host-file";
import { BLOCK_BYTES } from "./link-pace";

const MB = 1024 * 1024;

function byteAt(position: number): number {
  return (position * 31 + (position >> 16)) % 256;
}

/** A host whose reads take 10 ms on a clock of its own, one after another as on one link. */
function createHost(size: number, overrides: Partial<HostFileOptions> = {}) {
  const reads: { offset: number; length: number }[] = [];
  const waits: number[] = [];
  let clock = 0;
  let link: Promise<unknown> = Promise.resolve();
  const file = new HostFile({
    size,
    readPart(offset, length) {
      reads.push({ offset, length });
      const read = link.then(() => {
        clock += 10;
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

/**
 * Reads for ten seconds over a link with a speed and a distance, on a clock of its own. With
 * `thenMbit` the connection is lost at that moment and the next one, with that speed, gets twenty.
 * `biggestPiece` is of the last five seconds.
 */
async function playOver(link: { mbit: number; roundTripMs: number; thenMbit?: number }) {
  const { roundTripMs, thenMbit } = link;
  let { mbit } = link;
  let clock = 0;
  let linkFreeAt = 0;
  let bytes = 0;
  const pieces: { askedAt: number; length: number }[] = [];
  const arrivals: { at: number; run: () => void; fail: (error: Error) => void }[] = [];
  const { file } = createHost(200 * MB, {
    now: () => clock,
    async readPart(_offset, length) {
      pieces.push({ askedAt: clock, length });
      linkFreeAt = Math.max(linkFreeAt, clock + roundTripMs / 2) + (length * 8) / (mbit * 1000);
      await new Promise<void>((run, fail) =>
        arrivals.push({ at: linkFreeAt + roundTripMs / 2, run, fail }),
      );
      return new Uint8Array(length);
    },
  });
  void (async () => {
    for await (const chunk of file.stream(0, 200 * MB)) bytes += chunk.byteLength;
  })();
  const playUntil = async (end: number) => {
    while (clock < end) {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      const next = arrivals.shift()!;
      clock = next.at;
      next.run();
    }
  };
  await playUntil(10_000);
  if (thenMbit) {
    for (const { fail } of arrivals.splice(0)) fail(new Error("connection lost"));
    mbit = thenMbit;
    linkFreeAt = clock;
    await playUntil(30_000);
  }
  const last = pieces.filter(({ askedAt }) => askedAt > clock - 5_000);
  return {
    biggestPiece: Math.max(...last.map(({ length }) => length)),
    mbit: (bytes * 8) / clock / 1000,
  };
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

  it("asks for small pieces on a slow link, so chat does not wait long behind them", async () => {
    expect((await playOver({ mbit: 2, roundTripMs: 100 })).biggestPiece).toBe(BLOCK_BYTES);
  });

  it("goes back to small pieces when the connection comes back slower", async () => {
    const link = { mbit: 50, roundTripMs: 20 };
    expect((await playOver(link)).biggestPiece).toBeGreaterThan(BLOCK_BYTES);
    expect((await playOver({ ...link, thenMbit: 2 })).biggestPiece).toBe(BLOCK_BYTES);
  });

  it.each([
    { mbit: 20, roundTripMs: 100 },
    { mbit: 20, roundTripMs: 250 },
  ])("fills most of $mbit Mbit/s to a host $roundTripMs ms away", async (link) => {
    expect((await playOver(link)).mbit).toBeGreaterThan(0.75 * link.mbit);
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
