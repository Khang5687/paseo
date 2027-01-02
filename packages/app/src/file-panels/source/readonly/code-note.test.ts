import { describe, expect, it } from "vitest";
import { pickSourceLines } from "./code-note";

const LINES = [
  [{ text: "import a from 'a';" }],
  [{ text: "const " }, { text: "b" }, { text: " = a();" }],
  [{ text: "export default b;" }],
];

describe("pickSourceLines", () => {
  it("joins each circled line's pieces and numbers it from 1", () => {
    // Line 2 wrapped onto two rows of text.
    const rowBoxes = new Map([
      [0, { top: 0, height: 20 }],
      [1, { top: 20, height: 40 }],
      [2, { top: 60, height: 20 }],
    ]);
    const pick = pickSourceLines({
      path: "src/b.ts",
      lines: LINES,
      rowBoxes,
      band: { top: 15, bottom: 75, pick: "inside" },
    });
    expect(pick?.stretches).toEqual([{ top: 20, bottom: 80 }]);
    expect(pick?.target).toEqual({
      path: "src/b.ts",
      source: "file",
      lines: [
        { kind: "context", number: 2, text: "const b = a();" },
        { kind: "context", number: 3, text: "export default b;" },
      ],
    });
  });

  it("ignores boxes left from a longer version of the file", () => {
    const rowBoxes = new Map([
      [2, { top: 40, height: 20 }],
      [5, { top: 100, height: 20 }],
    ]);
    const pick = pickSourceLines({
      path: "src/b.ts",
      lines: LINES,
      rowBoxes,
      band: { top: 30, bottom: 130, pick: "touched" },
    });
    expect(pick?.target.lines.map((line) => line.number)).toEqual([3]);
  });
});
