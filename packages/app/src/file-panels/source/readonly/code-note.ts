import {
  rowsInBand,
  rowStretches,
  type CodeBand,
  type CodePick,
  type CodeRowBox,
} from "@/code-note/model";

interface SourceRow extends CodeRowBox {
  index: number;
}

/**
 * The lines a circle picks in a file's Source view. `rowBoxes` holds where each drawn line sits in
 * the list's content, by line index; a wrapped line is taller than one row of text.
 */
export function pickSourceLines(input: {
  path: string;
  lines: readonly (readonly { text: string }[])[];
  rowBoxes: ReadonlyMap<number, CodeRowBox>;
  band: CodeBand;
}): CodePick | null {
  const rows: SourceRow[] = [];
  for (const [index, box] of input.rowBoxes) {
    if (index < input.lines.length) rows.push({ index, top: box.top, height: box.height });
  }
  rows.sort((a, b) => a.index - b.index);
  const picked = rowsInBand(rows, input.band);
  if (picked.length === 0) return null;
  return {
    target: {
      path: input.path,
      source: "file",
      lines: picked.map((row) => ({
        kind: "context",
        number: row.index + 1,
        text: input.lines[row.index].map((token) => token.text).join(""),
      })),
    },
    stretches: rowStretches(picked),
  };
}
