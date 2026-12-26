import {
  rowsInBand,
  rowStretches,
  type CodeBand,
  type CodeNoteLine,
  type CodePick,
} from "@/code-note/model";
import type { DiffCell, DiffDocumentModel, DiffLineRow } from "./types";

function noteLine(cell: DiffCell | null): CodeNoteLine | null {
  if (!cell) return null;
  if (cell.type !== "add" && cell.type !== "remove" && cell.type !== "context") return null;
  return { kind: cell.type, number: cell.lineNumber, text: cell.content };
}

/** A split row holds a removed line on the left and its replacement on the right; context once. */
function rowLines(row: DiffLineRow): CodeNoteLine[] {
  const cells = row.cells;
  if (cells.length === 1) {
    const line = noteLine(cells[0]);
    return line ? [line] : [];
  }
  const left = noteLine(cells[0]);
  const right = noteLine(cells[1]);
  if (left?.kind === "context" && right) return [right];
  return [left, right].filter((line): line is CodeNoteLine => line !== null);
}

/**
 * The lines a circle picks in a diff. A circle that crosses two files keeps the file most of its
 * rows belong to, so the note names one path.
 */
export function pickDiffLines(model: DiffDocumentModel, band: CodeBand): CodePick | null {
  const lineRows = model.rows.filter((row): row is DiffLineRow => row.kind === "line");
  const picked = rowsInBand(lineRows, band).filter((row) => rowLines(row).length > 0);
  if (picked.length === 0) return null;
  const countByFile = new Map<number, number>();
  for (const row of picked) {
    countByFile.set(row.fileIndex, (countByFile.get(row.fileIndex) ?? 0) + 1);
  }
  let fileIndex = picked[0].fileIndex;
  for (const [candidate, count] of countByFile) {
    if (count > (countByFile.get(fileIndex) ?? 0)) fileIndex = candidate;
  }
  const rows = picked.filter((row) => row.fileIndex === fileIndex);
  return {
    target: { path: rows[0].path, source: "diff", lines: rows.flatMap(rowLines) },
    stretches: rowStretches(rows),
  };
}

/** Where a finger may start a selection: the line numbers, left of the code. */
export function diffGutterWidth(model: DiffDocumentModel): number {
  let widest = 0;
  for (const file of model.files) {
    if (file.gutterWidth > widest) widest = file.gutterWidth;
  }
  return widest;
}
