import type { ChangeSpec, Text } from "@codemirror/state";

/** A cell's place in its line: `from` and `to` are offsets into the line, pipes excluded. */
export interface TableCellSpan {
  from: number;
  to: number;
}

/** The first and last line numbers (1-based) of a table, header row first. */
export interface TableLines {
  first: number;
  last: number;
}

const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const CELL_BOX = /^\s*\[([ xX])\]\s*$/;

/**
 * Offsets of the pipes that split a row into cells. GFM splits on every unescaped pipe, inside
 * code spans too, so only a backslash protects one.
 */
export function tablePipes(line: string): number[] {
  const pipes: number[] = [];
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === "\\") index += 1;
    else if (character === "|") pipes.push(index);
  }
  return pipes;
}

/** The row's cells, left to right. A row may leave out its leading and trailing pipes. */
export function tableCells(line: string): TableCellSpan[] {
  const pipes = tablePipes(line);
  const leading = /^\s*\|/.test(line);
  const cells: TableCellSpan[] = [];
  let start = leading ? pipes[0] + 1 : 0;
  for (const pipe of leading ? pipes.slice(1) : pipes) {
    cells.push({ from: start, to: pipe });
    start = pipe + 1;
  }
  if (line.slice(start).trim() !== "") cells.push({ from: start, to: line.length });
  return cells;
}

function isTableRow(doc: Text, lineNumber: number): boolean {
  if (lineNumber < 1 || lineNumber > doc.lines) return false;
  const text = doc.line(lineNumber).text;
  return text.trim() !== "" && tablePipes(text).length > 0;
}

/** The table whose rows include the line at `pos`, or null when there is none. */
export function tableLinesAt(doc: Text, pos: number): TableLines | null {
  const at = doc.lineAt(Math.max(0, Math.min(pos, doc.length))).number;
  if (!isTableRow(doc, at)) return null;
  let first = at;
  while (isTableRow(doc, first - 1)) first -= 1;
  let last = at;
  while (isTableRow(doc, last + 1)) last += 1;
  // The header is the row above the delimiter row; a table needs both.
  for (let line = first; line < last; line += 1) {
    if (DELIMITER_ROW.test(doc.line(line + 1).text)) return { first: line, last };
  }
  return null;
}

/** The line number of a drawn row: row 0 is the header, the delimiter row is not drawn. */
function rowLine(table: TableLines, row: number): number | null {
  const line = row === 0 ? table.first : table.first + row + 1;
  return row < 0 || line > table.last ? null : line;
}

/** Where a cell's box character sits, and its state, when the cell holds only `[ ]` or `[x]`. */
function cellBoxAt(
  doc: Text,
  tablePos: number,
  row: number,
  col: number,
): { pos: number; checked: boolean } | null {
  const table = tableLinesAt(doc, tablePos);
  const lineNumber = table ? rowLine(table, row) : null;
  if (!lineNumber) return null;
  const line = doc.line(lineNumber);
  const cell = tableCells(line.text)[col];
  if (!cell) return null;
  const text = line.text.slice(cell.from, cell.to);
  const match = CELL_BOX.exec(text);
  if (!match) return null;
  return { pos: line.from + cell.from + text.indexOf("[") + 1, checked: match[1] !== " " };
}

/** `checked` or `unchecked` for a cell that holds only a box, else null. */
export function tableCellBoxState(
  doc: Text,
  tablePos: number,
  row: number,
  col: number,
): "checked" | "unchecked" | null {
  const box = cellBoxAt(doc, tablePos, row, col);
  if (!box) return null;
  return box.checked ? "checked" : "unchecked";
}

/** Ticks or unticks a cell's box: one character changes, nothing else. */
export function toggleTableCellBox(
  doc: Text,
  tablePos: number,
  row: number,
  col: number,
): ChangeSpec | null {
  const box = cellBoxAt(doc, tablePos, row, col);
  if (!box) return null;
  return { from: box.pos, to: box.pos + 1, insert: box.checked ? " " : "x" };
}

/**
 * Cells appended to a row. A row without a trailing pipe gains one only when its new last cell is
 * blank: a blank cell after the last pipe would not count as a cell.
 */
function cellsText(cells: string[], trailing: boolean): string {
  if (trailing) return cells.map((text) => `${text}|`).join("");
  if (cells[cells.length - 1].trim() === "") return ` |${cells.map((text) => `${text}|`).join("")}`;
  return cells.map((text) => ` |${text.trimEnd()}`).join("");
}

function hasTrailingPipe(text: string): boolean {
  const trimmed = text.trimEnd();
  const pipes = tablePipes(trimmed);
  return pipes.length > 0 && pipes[pipes.length - 1] === trimmed.length - 1;
}

/**
 * A blank row after the table's last row, with a leading pipe when the header has one. It always
 * ends with a pipe: without one, its last blank cell would not count.
 */
export function addTableRow(doc: Text, tablePos: number): ChangeSpec | null {
  const table = tableLinesAt(doc, tablePos);
  if (!table) return null;
  const header = doc.line(table.first).text;
  const columns = Math.max(1, tableCells(doc.line(table.first + 1).text).length);
  const leading = /^\s*\|/.test(header) ? "|" : "";
  const row = `${leading}${Array<string>(columns).fill("  ").join("|")}|`;
  return { from: doc.line(table.last).to, insert: `\n${row}` };
}

/**
 * A column after the last one: `header` in the header row, `---` in the delimiter row and a blank
 * cell in each body row. A short body row gets the blank cells it was missing first, so the new
 * cell lands in the new column.
 */
export function addTableColumn(doc: Text, tablePos: number, header: string): ChangeSpec[] | null {
  const table = tableLinesAt(doc, tablePos);
  if (!table) return null;
  const columns = tableCells(doc.line(table.first + 1).text).length;
  const changes: ChangeSpec[] = [];
  for (let number = table.first; number <= table.last; number += 1) {
    const line = doc.line(number);
    const trailing = hasTrailingPipe(line.text);
    let cell = "  ";
    if (number === table.first) cell = ` ${header} `;
    else if (number === table.first + 1) cell = " --- ";
    const missing = Math.max(0, columns - tableCells(line.text).length);
    const cells = [...Array<string>(missing).fill("  "), cell];
    changes.push({
      from: line.from + line.text.trimEnd().length,
      insert: cellsText(cells, trailing),
    });
  }
  return changes;
}
