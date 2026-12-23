import { describe, expect, it } from "vitest";
import {
  countsAsAskRoom,
  hasStreetRoom,
  keepOwnPick,
  nextStreetSize,
  ownPickOf,
  snapStreetSize,
  STREET_BAR_HEIGHT,
  STREET_SMALL_HEIGHT,
  streetHeight,
  streetHeightOver,
  streetSize,
  type StreetSizeInput,
} from "./street-size";

const TABLET: StreetSizeInput = {
  phone: false,
  saved: "half",
  full: false,
  busy: false,
  own: null,
};

describe("streetSize", () => {
  it("shrinks while he works on a round and goes back after", () => {
    expect(streetSize(TABLET)).toBe("half");
    expect(streetSize({ ...TABLET, busy: true })).toBe("small");
    expect(streetSize({ ...TABLET, full: true, busy: true })).toBe("small");
  });

  it("leaves the size he picks himself during a round alone", () => {
    expect(streetSize({ ...TABLET, busy: true, own: "round" })).toBe("half");
    expect(streetSize({ ...TABLET, busy: true, own: "round", full: true })).toBe("full");
    // Picked before the round, it does not hold against the round.
    expect(streetSize({ ...TABLET, busy: true, own: "question" })).toBe("small");
  });

  it("is a strip on a phone, or the whole screen", () => {
    expect(streetSize({ ...TABLET, phone: true })).toBe("small");
    expect(streetSize({ ...TABLET, phone: true, full: true })).toBe("full");
    expect(nextStreetSize("small", true)).toBe("full");
    expect(nextStreetSize("full", true)).toBe("small");
  });
});

describe("streetHeightOver", () => {
  const room = { height: 710, tall: false };
  const half = streetHeight("half", room);

  it("gives up only the room the question's keys need", () => {
    // 340 of the card and 8 of air do not fit in 270: the street gives 78.
    expect(streetHeightOver({ street: half, view: 270, needed: 340 }, room)).toBe(half - 78);
  });

  it("stays half over a short question and never gets under the strip", () => {
    expect(streetHeightOver({ street: half, view: 270, needed: 200 }, room)).toBe(half);
    expect(streetHeightOver({ street: half, view: 270, needed: 2000 }, room)).toBe(
      STREET_SMALL_HEIGHT,
    );
  });

  it("lands on the same height wherever the street was when it was measured", () => {
    const wanted = streetHeightOver({ street: half, view: 270, needed: 340 }, room);
    for (const street of [STREET_SMALL_HEIGHT, 200, 400]) {
      const view = 270 + half - street;
      expect(streetHeightOver({ street, view, needed: 340 }, room)).toBe(wanted);
    }
  });
});

describe("countsAsAskRoom", () => {
  const room = { height: 1050, tall: true };
  const half = streetHeight("half", room);

  /** Where the street ends up when each measure comes long after the first layouts. */
  function settle(viewUnderHalf: number, needed: number): { street: number; view: number } {
    let street = half;
    for (;;) {
      // What shows of the card is never less than nothing, however much is missing.
      const view = Math.max(0, viewUnderHalf + half - street);
      const ask = { street, view, needed };
      const next = countsAsAskRoom(ask, 5_000) ? streetHeightOver(ask, room) : street;
      if (next === street) return { street, view };
      street = next;
    }
  }

  it("goes on until the ask shows when the card started squeezed to nothing", () => {
    const { street, view } = settle(-60, 90);
    expect(view).toBeGreaterThanOrEqual(90);
    expect(street).toBeGreaterThan(STREET_SMALL_HEIGHT);
  });

  it("leaves the street alone once the ask shows, whatever else grows later", () => {
    expect(countsAsAskRoom({ street: half, view: 200, needed: 200 }, 5_000)).toBe(false);
    expect(countsAsAskRoom({ street: half, view: 200, needed: 200 }, 100)).toBe(true);
  });
});

describe("hasStreetRoom", () => {
  it("leaves a phone on its side and a low window to the question", () => {
    // What a 1280×800 tablet, an 800×640 window and an 844×390 phone leave over the bottom bar.
    expect([637, 533, 283].map(hasStreetRoom)).toEqual([true, false, false]);
  });
});

describe("his own pick", () => {
  it("holds against the question's need for room until no chat waits", () => {
    const own = ownPickOf("half", false);
    expect(own).toBe("question");
    expect(keepOwnPick(own, { busy: false, waiting: true })).toBe("question");
    expect(keepOwnPick(own, { busy: false, waiting: false })).toBeNull();
  });

  it("made in a round outlives the round while chats still wait", () => {
    const own = ownPickOf("half", true);
    expect(own).toBe("round");
    expect(keepOwnPick(own, { busy: true, waiting: true })).toBe("round");
    expect(keepOwnPick(own, { busy: false, waiting: true })).toBe("question");
    expect(keepOwnPick(own, { busy: false, waiting: false })).toBeNull();
  });

  it("is not made by a look at the whole street", () => {
    expect(ownPickOf("full", false)).toBeNull();
  });
});

describe("streetHeight and snapStreetSize", () => {
  const wide = (height: number) => ({ height, tall: false });

  it("leaves the question more than half, the bar included, and most in a tall window", () => {
    expect(streetHeight("half", wide(700))).toBe(280 - STREET_BAR_HEIGHT);
    expect(streetHeight("half", { height: 1000, tall: true })).toBe(350 - STREET_BAR_HEIGHT);
    expect(streetHeight("full", wide(700))).toBe(700 - STREET_BAR_HEIGHT);
  });

  it("never gets smaller than the strip in a low window", () => {
    expect(streetHeight("half", wide(200))).toBe(STREET_SMALL_HEIGHT);
    expect(streetHeight("full", wide(100))).toBe(STREET_SMALL_HEIGHT);
  });

  it("lets go to the nearest size", () => {
    expect(snapStreetSize(150, wide(700))).toBe("small");
    expect(snapStreetSize(300, wide(700))).toBe("half");
    expect(snapStreetSize(600, wide(700))).toBe("full");
  });
});
