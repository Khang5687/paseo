import { describe, expect, it } from "vitest";
import {
  nextStreetSize,
  snapStreetSize,
  STREET_BAR_HEIGHT,
  STREET_SMALL_HEIGHT,
  streetHeight,
  streetSize,
  type StreetSizeInput,
} from "./street-size";

const TABLET: StreetSizeInput = {
  phone: false,
  saved: "half",
  full: false,
  busy: false,
  hisOwn: false,
};

describe("streetSize", () => {
  it("shrinks while he works on a round and goes back after", () => {
    expect(streetSize(TABLET)).toBe("half");
    expect(streetSize({ ...TABLET, busy: true })).toBe("small");
    expect(streetSize({ ...TABLET, full: true, busy: true })).toBe("small");
  });

  it("leaves the size he picks himself during a round alone", () => {
    expect(streetSize({ ...TABLET, busy: true, hisOwn: true })).toBe("half");
    expect(streetSize({ ...TABLET, busy: true, hisOwn: true, full: true })).toBe("full");
  });

  it("is a strip on a phone, or the whole screen", () => {
    expect(streetSize({ ...TABLET, phone: true })).toBe("small");
    expect(streetSize({ ...TABLET, phone: true, full: true })).toBe("full");
    expect(nextStreetSize("small", true)).toBe("full");
    expect(nextStreetSize("full", true)).toBe("small");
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
