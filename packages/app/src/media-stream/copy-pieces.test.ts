import { describe, expect, it } from "vitest";
import {
  formatPieceList,
  PIECE_LIST_NAME,
  readHostPieces,
  servePieces,
  type HostPiecesOptions,
} from "./copy-pieces";
import { BLOCK_BYTES, LinkPace } from "./link-pace";

class LostConnectionError extends Error {}

/** Pieces of two blocks and a bit, each filled with its number. */
function createHost(options: Partial<HostPiecesOptions> & { size?: number } = {}) {
  const { size = 2 * BLOCK_BYTES + 7, ...overrides } = options;
  const asked: string[] = [];
  let refusals = 0;
  const pieces = readHostPieces({
    durationSeconds: 9,
    async readPart(piece, offset, length) {
      asked.push(`${piece}@${offset / BLOCK_BYTES}`);
      return new Uint8Array(Math.max(0, Math.min(length, size - offset))).fill(piece);
    },
    canRetry: (error) => error instanceof LostConnectionError,
    onRefused: () => (refusals += 1),
    pace: new LinkPace(() => 0),
    now: () => 0,
    wait: async () => {},
    ...overrides,
  });
  return { pieces, asked, refusals: () => refusals };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

describe("the list of pieces", () => {
  it("names every piece and how long it is, the last one shorter", () => {
    expect(formatPieceList(5.5).split("\n").slice(5)).toEqual([
      "#EXTINF:2.000,",
      "0.ts",
      "#EXTINF:2.000,",
      "1.ts",
      "#EXTINF:1.500,",
      "2.ts",
      "#EXT-X-ENDLIST",
      "",
    ]);
  });
});

describe("readHostPieces", () => {
  it.each([0, 1, BLOCK_BYTES, 2 * BLOCK_BYTES + 7])(
    "puts a piece of %i bytes together",
    async (size) => {
      const { pieces } = createHost({ size });
      expect(await pieces.readPiece(3)).toEqual(new Uint8Array(size).fill(3));
    },
  );

  it("asks for each piece once, and for the next one ahead of time", async () => {
    const { pieces, asked } = createHost({ size: 10 });
    await Promise.all([pieces.readPiece(0), pieces.readPiece(0)]);
    await settle();
    expect(asked).toEqual(["0@0", "1@0"]);
    await pieces.readPiece(4);
    await settle();
    expect(asked).toEqual(["0@0", "1@0", "4@0"]);
  });

  it("goes on after a lost connection", async () => {
    let failures = 2;
    const { pieces, refusals } = createHost({
      async readPart() {
        failures -= 1;
        if (failures >= 0) throw new LostConnectionError();
        return new Uint8Array([1]);
      },
    });
    expect(await pieces.readPiece(0)).toEqual(new Uint8Array([1]));
    expect(refusals()).toBe(0);
  });

  it("says when the host gives no more, but not once it is closed", async () => {
    const refuse = async () => {
      throw new Error("for another viewing");
    };
    const open = createHost({ readPart: refuse });
    await expect(open.pieces.readPiece(0)).rejects.toThrow("for another viewing");
    expect(open.refusals()).toBe(1);

    const closed = createHost({ readPart: refuse });
    closed.pieces.close();
    await expect(closed.pieces.readPiece(0)).rejects.toThrow();
    expect(closed.refusals()).toBe(0);
  });

  it("does not take a piece the player jumped away from for a refusal", async () => {
    const drops: (() => void)[] = [];
    const { pieces, asked, refusals } = createHost({
      readPart(piece) {
        asked.push(`${piece}`);
        if (piece !== 0 || drops.length > 0) return Promise.resolve(new Uint8Array([piece]));
        return new Promise((_resolve, reject) => {
          drops.push(() => reject(new Error("overtaken")));
        });
      },
    });
    const left = pieces.readPiece(0);
    await pieces.readPiece(3);
    await settle();
    expect(await pieces.readPiece(0)).toEqual(new Uint8Array([0]));
    drops[0]!();
    await expect(left).rejects.toThrow("overtaken");
    expect(refusals()).toBe(0);
    expect(asked.filter((piece) => piece === "0")).toHaveLength(2);
  });
});

describe("servePieces", () => {
  it("has the list and the pieces in it, and nothing else", async () => {
    const find = servePieces(createHost({ size: 10 }).pieces);
    expect(await find(PIECE_LIST_NAME)).toMatchObject({ mimeType: "audio/mpegurl" });
    expect(await find("4.ts")).toMatchObject({ mimeType: "video/mp2t", size: 10 });
    for (const name of ["5.ts", "-1.ts", "x.ts", "0.ts/..", ""])
      expect(await find(name)).toBeNull();
  });
});
