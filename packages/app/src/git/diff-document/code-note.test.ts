import type { ParsedDiffFile } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import { pickDiffLines } from "./code-note";
import { buildDiffDocumentModel } from "./model";
import { createTestDiffModelInput } from "./testing";
import type { DiffDocumentModel, DiffLineRow, TextMeasurer } from "./types";

const measureText: TextMeasurer = { measure: (text) => Array.from(text).length * 10 };

function file(path: string, lines: ParsedDiffFile["hunks"][number]["lines"]): ParsedDiffFile {
  return {
    path,
    isNew: false,
    isDeleted: false,
    additions: lines.filter((line) => line.type === "add").length,
    deletions: lines.filter((line) => line.type === "remove").length,
    hunks: [{ oldStart: 10, oldCount: 3, newStart: 10, newCount: 3, lines }],
  };
}

const APP = file("src/app.ts", [
  { type: "context", content: "start();" },
  { type: "remove", content: "stop();" },
  { type: "add", content: "pause();" },
  { type: "context", content: "end();" },
]);
const UTIL = file("src/util.ts", [
  { type: "context", content: "a();" },
  { type: "add", content: "b();" },
]);

function lineRows(model: DiffDocumentModel, path: string): DiffLineRow[] {
  return model.rows.filter(
    (row): row is DiffLineRow =>
      row.kind === "line" && row.path === path && row.cells.some((cell) => cell?.type !== "header"),
  );
}

/** A loop from just inside the first row's top to just inside the last row's bottom. */
function loopAround(rows: readonly DiffLineRow[]) {
  const last = rows[rows.length - 1];
  return { top: rows[0].top + 2, bottom: last.top + last.height - 2, pick: "inside" as const };
}

describe("pickDiffLines", () => {
  const model = buildDiffDocumentModel(createTestDiffModelInput([APP, UTIL], measureText));

  it("takes the circled lines with the old number for a removed line", () => {
    const rows = lineRows(model, "src/app.ts");
    const pick = pickDiffLines(model, loopAround(rows));
    expect(pick?.target).toEqual({
      path: "src/app.ts",
      source: "diff",
      lines: [
        { kind: "context", number: 10, text: "start();" },
        { kind: "remove", number: 11, text: "stop();" },
        { kind: "add", number: 11, text: "pause();" },
        { kind: "context", number: 12, text: "end();" },
      ],
    });
  });

  it("keeps the file most of a circle's lines belong to", () => {
    const app = lineRows(model, "src/app.ts");
    const util = lineRows(model, "src/util.ts");
    // From the last line of the first file through both lines of the second.
    const band = {
      top: app[app.length - 1].top + 2,
      bottom: util[1].top + 18,
      pick: "inside" as const,
    };
    const pick = pickDiffLines(model, band);
    expect(pick?.target.path).toBe("src/util.ts");
    // The first file's line is not in the note, so it is not marked either.
    expect(pick?.stretches).toEqual([{ top: util[0].top, bottom: util[1].top + util[1].height }]);
  });

  it("finds no lines in the space after the last file", () => {
    const band = { top: model.height + 100, bottom: model.height + 140, pick: "inside" as const };
    expect(pickDiffLines(model, band)).toBeNull();
  });

  it("puts a split row's removed and added halves in order", () => {
    const split = buildDiffDocumentModel(
      createTestDiffModelInput([APP], measureText, { layout: "split" }),
    );
    const rows = lineRows(split, "src/app.ts");
    const pick = pickDiffLines(split, loopAround(rows));
    expect(pick?.target.lines).toEqual([
      { kind: "context", number: 10, text: "start();" },
      { kind: "remove", number: 11, text: "stop();" },
      { kind: "add", number: 11, text: "pause();" },
      { kind: "context", number: 12, text: "end();" },
    ]);
  });
});
