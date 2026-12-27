import { describe, expect, it } from "vitest";
import {
  appendCodeNote,
  codeNoteRange,
  formatCodeNote,
  rowsInBand,
  rowStretches,
  strokeSpan,
  type CodeNoteLine,
  type CodeNoteTarget,
} from "./model";

/** Rows 20 px tall, numbered from 1, the way a code view stacks lines. */
const ROWS = Array.from({ length: 10 }, (_, index) => ({
  line: index + 1,
  top: index * 20,
  height: 20,
}));

function lineNumbers(rows: readonly { line: number }[]): number[] {
  return rows.map((row) => row.line);
}

function fileLines(first: number, texts: readonly string[]): CodeNoteLine[] {
  return texts.map((text, index) => ({ kind: "context", number: first + index, text }));
}

describe("strokeSpan", () => {
  it("spans a loop from its highest to its lowest point", () => {
    const loop = [
      { x: 100, y: 47 },
      { x: 20, y: 30 },
      { x: 10, y: 75 },
      { x: 90, y: 92 },
      { x: 110, y: 50 },
    ];
    expect(strokeSpan(loop)).toEqual({ top: 30, bottom: 92 });
  });

  it("has no span without points", () => {
    expect(strokeSpan([])).toBeNull();
  });
});

describe("rowsInBand", () => {
  it("picks the lines a loop goes round, not the ones its edges graze", () => {
    // Lines 2-4 sit at 20-80; the loop dips into lines 1 and 5 without reaching their middles.
    const picked = rowsInBand(ROWS, { top: 14, bottom: 86, pick: "inside" });
    expect(lineNumbers(picked)).toEqual([2, 3, 4]);
  });

  it("picks the one line a short tick lies on", () => {
    const picked = rowsInBand(ROWS, { top: 44, bottom: 48, pick: "inside" });
    expect(lineNumbers(picked)).toEqual([3]);
  });

  it("picks from the line a finger was held on to the line under it", () => {
    // Held at the bottom of line 1, let go near the top of line 4.
    const picked = rowsInBand(ROWS, { top: 18, bottom: 62, pick: "touched" });
    expect(lineNumbers(picked)).toEqual([1, 2, 3, 4]);
    // One pixel higher the finger is still on line 3.
    const shorter = rowsInBand(ROWS, { top: 18, bottom: 59, pick: "touched" });
    expect(lineNumbers(shorter)).toEqual([1, 2, 3]);
  });

  it("picks one line when a finger lets go where it was held", () => {
    const picked = rowsInBand(ROWS, { top: 40, bottom: 40, pick: "touched" });
    expect(lineNumbers(picked)).toEqual([3]);
  });

  it("picks nothing below the last line", () => {
    expect(rowsInBand(ROWS, { top: 400, bottom: 420, pick: "inside" })).toEqual([]);
  });
});

describe("rowStretches", () => {
  it("covers exactly the lines a finger drag picks", () => {
    const picked = rowsInBand(ROWS, { top: 38, bottom: 62, pick: "touched" });
    expect(lineNumbers(picked)).toEqual([2, 3, 4]);
    expect(rowStretches(picked)).toEqual([{ top: 20, bottom: 80 }]);
  });

  it("joins lines a rounding error apart and leaves a real gap open", () => {
    const rows = [
      { top: 0, height: 20 },
      { top: 20.4, height: 20 },
      { top: 70, height: 20 },
    ];
    expect(rowStretches(rows)).toEqual([
      { top: 0, bottom: 40.4 },
      { top: 70, bottom: 90 },
    ]);
  });
});

describe("codeNoteRange", () => {
  it("names one line or a span of lines", () => {
    expect(codeNoteRange(fileLines(40, ["a"]))).toBe("line 40");
    expect(codeNoteRange(fileLines(40, ["a", "b", "c"]))).toBe("lines 40-42");
  });

  it("names the new file's lines when a change was circled", () => {
    const lines: CodeNoteLine[] = [
      { kind: "context", number: 9, text: "a" },
      { kind: "remove", number: 10, text: "old" },
      { kind: "add", number: 10, text: "new" },
      { kind: "add", number: 11, text: "more" },
    ];
    expect(codeNoteRange(lines)).toBe("lines 9-11");
  });

  it("says the lines were removed when only removed lines were circled", () => {
    const lines: CodeNoteLine[] = [
      { kind: "remove", number: 12, text: "a" },
      { kind: "remove", number: 14, text: "c" },
    ];
    expect(codeNoteRange(lines)).toBe("removed lines 12-14");
  });
});

describe("formatCodeNote", () => {
  it("writes the path, the lines, the note, then the code", () => {
    const target: CodeNoteTarget = {
      path: "src/auth/login.ts",
      source: "file",
      lines: fileLines(40, ["if (!user) {", "  return deny();", "}"]),
    };
    expect(formatCodeNote({ target, note: "  this check runs twice\n" })).toBe(
      [
        "src/auth/login.ts lines 40-42:",
        "this check runs twice",
        "```ts",
        "if (!user) {",
        "  return deny();",
        "}",
        "```",
      ].join("\n"),
    );
  });

  it("marks a diff's added, removed and unchanged lines", () => {
    const target: CodeNoteTarget = {
      path: "src/app.ts",
      source: "diff",
      lines: [
        { kind: "context", number: 3, text: "start();" },
        { kind: "remove", number: 4, text: "stop();" },
        { kind: "add", number: 4, text: "pause();" },
      ],
    };
    expect(formatCodeNote({ target, note: "why pause?" })).toBe(
      [
        "src/app.ts lines 3-4:",
        "why pause?",
        "```diff",
        " start();",
        "-stop();",
        "+pause();",
        "```",
      ].join("\n"),
    );
  });

  it("leaves the note line out when nothing was written", () => {
    const target: CodeNoteTarget = {
      path: "Makefile",
      source: "file",
      lines: fileLines(1, ["all:"]),
    };
    expect(formatCodeNote({ target, note: "   " })).toBe("Makefile line 1:\n```\nall:\n```");
  });

  it("counts the lines past the first 40 instead of pasting them", () => {
    const texts = Array.from({ length: 45 }, (_, index) => `line ${index + 1}`);
    const target: CodeNoteTarget = { path: "a.py", source: "file", lines: fileLines(1, texts) };
    const text = formatCodeNote({ target, note: "" });
    expect(text).toContain("line 40\n… 5 more lines\n```");
    expect(text).not.toContain("line 41");
    expect(text.startsWith("a.py lines 1-45:")).toBe(true);
  });

  it("uses a longer fence when the code holds a fence", () => {
    const target: CodeNoteTarget = {
      path: "README.md",
      source: "file",
      lines: fileLines(3, ["```sh", "npm test", "```"]),
    };
    expect(formatCodeNote({ target, note: "" })).toBe(
      "README.md lines 3-5:\n````md\n```sh\nnpm test\n```\n````",
    );
  });
});

describe("appendCodeNote", () => {
  it("is the note alone in an empty draft", () => {
    expect(appendCodeNote("  \n", "a.ts line 1:")).toBe("a.ts line 1:");
  });

  it("stacks notes after what was typed, a blank line apart", () => {
    const first = appendCodeNote("please review\n", "a.ts line 1:\n```ts\nx\n```");
    const second = appendCodeNote(first, "b.ts line 2:\n```ts\ny\n```");
    expect(second).toBe(
      "please review\n\na.ts line 1:\n```ts\nx\n```\n\nb.ts line 2:\n```ts\ny\n```",
    );
  });
});
