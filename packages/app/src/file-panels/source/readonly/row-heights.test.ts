import { describe, expect, it } from "vitest";
import { createRowHeights } from "./row-heights";

describe("createRowHeights", () => {
  it("moves the rows below a measured row, whatever was asked before", () => {
    const rows = createRowHeights(20);
    expect(rows.layoutOf(100)).toEqual({ length: 20, offset: 2000, index: 100 });

    rows.set(40, 50);
    rows.set(10, 18);

    expect(rows.layoutOf(10)).toEqual({ length: 18, offset: 200, index: 10 });
    expect(rows.layoutOf(40)).toEqual({ length: 50, offset: 798, index: 40 });
    expect(rows.layoutOf(41).offset).toBe(848);
    expect(rows.layoutOf(100).offset).toBe(2028);
  });

  it("takes a new height for a row it already measured", () => {
    const rows = createRowHeights(20);
    rows.set(0, 50);
    expect(rows.layoutOf(1).offset).toBe(50);
    rows.set(0, 35);
    expect(rows.layoutOf(1).offset).toBe(35);
  });
});
