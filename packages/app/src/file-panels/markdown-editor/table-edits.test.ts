import { ChangeSet, Text, type ChangeSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  addTableColumn,
  addTableRow,
  tableCellBoxState,
  tableCells,
  tableLinesAt,
  toggleTableCellBox,
} from "./table-edits";

function doc(source: string): Text {
  return Text.of(source.split("\n"));
}

function apply(source: string, changes: ChangeSpec | null): string {
  if (!changes) throw new Error("expected a change");
  const text = doc(source);
  return ChangeSet.of(changes, text.length).apply(text).toString();
}

const TASKS = [
  "# Plan",
  "",
  "| Task | Done | Owner |",
  "| --- | :-: | --- |",
  "| Ship | [ ] | ken |",
  "| Test |  [x]  | ana |",
  "",
  "after",
].join("\n");
const TABLE_POS = doc(TASKS).line(3).from;

describe("tableCells", () => {
  it("splits on unescaped pipes only, code spans included", () => {
    const line = "| a \\| b | `x|y` |";
    expect(tableCells(line).map((cell) => line.slice(cell.from, cell.to))).toEqual([
      " a \\| b ",
      " `x",
      "y` ",
    ]);
  });

  it("reads rows without outer pipes", () => {
    const line = "a | b";
    expect(tableCells(line).map((cell) => line.slice(cell.from, cell.to))).toEqual(["a ", " b"]);
  });
});

describe("tableLinesAt", () => {
  it("finds the whole table from any of its rows", () => {
    const text = doc(TASKS);
    expect(tableLinesAt(text, TABLE_POS)).toEqual({ first: 3, last: 6 });
    expect(tableLinesAt(text, text.line(5).from + 3)).toEqual({ first: 3, last: 6 });
  });

  it("needs a delimiter row", () => {
    expect(tableLinesAt(doc("a | b\nc | d"), 0)).toBeNull();
  });
});

describe("toggleTableCellBox", () => {
  it("ticks an empty box by changing one character", () => {
    const next = apply(TASKS, toggleTableCellBox(doc(TASKS), TABLE_POS, 1, 1));
    expect(next).toBe(TASKS.replace("| Ship | [ ] |", "| Ship | [x] |"));
    expect(next.length).toBe(TASKS.length);
  });

  it("unticks a ticked box and keeps the cell's padding", () => {
    const next = apply(TASKS, toggleTableCellBox(doc(TASKS), TABLE_POS, 2, 1));
    expect(next).toBe(TASKS.replace("|  [x]  |", "|  [ ]  |"));
  });

  it("leaves cells that hold more than a box alone", () => {
    const source = "| a |\n| - |\n| [ ] todo |";
    expect(toggleTableCellBox(doc(source), 0, 1, 0)).toBeNull();
    expect(tableCellBoxState(doc(source), 0, 1, 0)).toBeNull();
  });

  it("reads box states by drawn row, skipping the delimiter row", () => {
    const text = doc(TASKS);
    expect(tableCellBoxState(text, TABLE_POS, 1, 1)).toBe("unchecked");
    expect(tableCellBoxState(text, TABLE_POS, 2, 1)).toBe("checked");
    expect(tableCellBoxState(text, TABLE_POS, 0, 1)).toBeNull();
    expect(tableCellBoxState(text, TABLE_POS, 3, 1)).toBeNull();
  });

  it("ticks a box in a header cell", () => {
    const source = "| [ ] | b |\n| --- | --- |";
    expect(apply(source, toggleTableCellBox(doc(source), 0, 0, 0))).toBe(
      "| [x] | b |\n| --- | --- |",
    );
  });
});

describe("addTableRow", () => {
  it("adds a blank row after the last row and touches nothing else", () => {
    const next = apply(TASKS, addTableRow(doc(TASKS), TABLE_POS));
    expect(next).toBe(
      TASKS.replace("| Test |  [x]  | ana |", "| Test |  [x]  | ana |\n|  |  |  |"),
    );
  });

  it("keeps a table without outer pipes in its style", () => {
    const source = "a | b\n--- | ---\n1 | 2";
    expect(apply(source, addTableRow(doc(source), 0))).toBe(`${source}\n  |  |`);
    expect(tableLinesAt(doc(`${source}\n  |  |`), 0)).toEqual({ first: 1, last: 4 });
  });
});

describe("addTableColumn", () => {
  it("adds a header, a delimiter and a blank cell to each row", () => {
    const source = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    expect(apply(source, addTableColumn(doc(source), 0, "New"))).toBe(
      "| a | b | New |\n| --- | --- | --- |\n| 1 | 2 |  |",
    );
  });

  it("pads a short row so the new cell lands in the new column", () => {
    const source = "| a | b |\n| --- | --- |\n| 1 |";
    expect(apply(source, addTableColumn(doc(source), 0, "New"))).toBe(
      "| a | b | New |\n| --- | --- | --- |\n| 1 |  |  |",
    );
  });

  it("works on a table without outer pipes", () => {
    const source = "a | b\n--- | ---\n1 | 2";
    const next = apply(source, addTableColumn(doc(source), 0, "New"));
    expect(next).toBe("a | b | New\n--- | --- | ---\n1 | 2 |  |");
    expect(tableCells(doc(next).line(3).text)).toHaveLength(3);
  });

  it("leaves trailing spaces after the last pipe where they were", () => {
    const source = "| a |  \n| --- |\n| 1 |";
    expect(apply(source, addTableColumn(doc(source), 0, "New"))).toBe(
      "| a | New |  \n| --- | --- |\n| 1 |  |",
    );
  });
});
