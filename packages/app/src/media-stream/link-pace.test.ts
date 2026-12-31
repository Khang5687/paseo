import { describe, expect, it } from "vitest";
import { BLOCK_BYTES, LinkPace } from "./link-pace";

/** Reads for `seconds` with three pieces on their way at once, as a file does. */
function readOver(link: { mbit: number; roundTripMs: number }, seconds: number) {
  let clock = 0;
  let linkFreeAt = 0;
  const pace = new LinkPace(() => clock);
  const speeds: (number | null)[] = [];
  const onTheirWay: { askedAt: number; arrivedAt: number; bytes: number }[] = [];
  const ask = () => {
    const bytes = pace.pieceBlocks * BLOCK_BYTES;
    linkFreeAt =
      Math.max(linkFreeAt, clock + link.roundTripMs / 2) + (bytes * 8) / (link.mbit * 1000);
    onTheirWay.push({ askedAt: clock, arrivedAt: linkFreeAt + link.roundTripMs / 2, bytes });
  };
  for (let piece = 0; piece < 3; piece += 1) ask();
  while (clock < seconds * 1000) {
    const piece = onTheirWay.shift()!;
    clock = piece.arrivedAt;
    pace.arrived(piece);
    speeds.push(pace.speed());
    ask();
  }
  const known = speeds.filter((speed) => speed !== null).map((speed) => speed / 1_000_000);
  return { pace, known, waitUntil: (time: number) => (clock = time) };
}

describe("LinkPace", () => {
  it.each([
    { mbit: 1, roundTripMs: 100 },
    { mbit: 5, roundTripMs: 100 },
    { mbit: 5, roundTripMs: 20 },
    { mbit: 20, roundTripMs: 100 },
  ])("knows a link of $mbit Mbit/s and $roundTripMs ms from its first pieces", (link) => {
    const { known } = readOver(link, 3);
    expect(known[0]! / link.mbit).toBeCloseTo(1, 0);
    expect(known.at(-1)! / link.mbit).toBeCloseTo(1, 1);
  });

  it("never takes a quick link to a host far away for a slow one", () => {
    const { known } = readOver({ mbit: 100, roundTripMs: 200 }, 5);
    expect(Math.min(...known)).toBeGreaterThan(30);
  });

  it("learns nothing from pieces asked for just before the last one came", () => {
    const pace = new LinkPace(() => 1000);
    for (let index = 0; index < 8; index += 1) {
      const askedAt = index * 100;
      pace.arrived({ askedAt, arrivedAt: askedAt + 110, bytes: BLOCK_BYTES });
    }
    expect(pace.speed()).toBeNull();
  });

  it("forgets the speed with the connection, and after a while", () => {
    const lost = readOver({ mbit: 5, roundTripMs: 20 }, 3).pace;
    lost.lost();
    expect(lost.speed()).toBeNull();

    const old = readOver({ mbit: 5, roundTripMs: 20 }, 3);
    old.waitUntil(3_600_000);
    expect(old.pace.speed()).toBeNull();
  });
});
