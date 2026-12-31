import { describe, expect, it } from "vitest";
import { placeFlight, START_SCALE } from "./flight-place";

describe("placeFlight", () => {
  it("starts with its end on Send, and stands where the pill is", () => {
    const from = { x: 310, y: 740, width: 36, height: 36 };
    const to = { x: 16, y: 624, width: 92, height: 28 };
    const corner = { x: 10, y: 600, width: 180, height: 20 };
    const { stand, awayX, awayY } = placeFlight({ id: "a", words: "", from, to }, corner);
    expect(stand).toEqual({ left: 6, top: 24, height: 28 });
    const middle = to.x + corner.width / 2 + awayX;
    expect(middle + (corner.width * START_SCALE) / 2).toBeCloseTo(from.x + from.width);
    expect(to.y + to.height / 2 + awayY).toBe(from.y + from.height / 2);
  });
});
