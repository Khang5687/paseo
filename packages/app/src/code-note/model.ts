/**
 * Code notes: lines circled in a diff or a file's Source view, plus what the person wrote about
 * them, put into a chat's message box for its agent.
 */

export type CodeNoteLineKind = "add" | "remove" | "context";

export interface CodeNoteLine {
  kind: CodeNoteLineKind;
  /** The old file's number for a removed line, the new file's for the rest. */
  number: number | null;
  text: string;
}

export interface CodeNoteTarget {
  path: string;
  /** Diff lines carry `+`, `-` or a space in the message; a file's lines go in as they are. */
  source: "diff" | "file";
  lines: CodeNoteLine[];
}

/** A vertical stretch, in pixels. */
export interface Span {
  top: number;
  bottom: number;
}

/** The lines a band picks, and where they sit in the view's content. */
export interface CodePick {
  target: CodeNoteTarget;
  stretches: Span[];
}

/** What a code view needs to offer circling: where picked lines go, and whether a note is open. */
export interface CodeCircle {
  onCircle: (target: CodeNoteTarget) => void;
  /** A note box is open; the circle stays drawn until it closes. */
  open: boolean;
}

/** A vertical stretch of the view's content, in content pixels, and how it picks lines. */
export interface CodeBand extends Span {
  /** A Pencil loop goes round the lines it means; a finger drag runs over them. */
  pick: "inside" | "touched";
}

export interface CodeRowBox {
  top: number;
  height: number;
}

interface StrokePoint {
  y: number;
}

/** More lines than this go into the message as a count, so one circle cannot flood the draft. */
export const CODE_NOTE_MAX_LINES = 40;

/** The stretch a stroke covers, top to bottom. */
export function strokeSpan(points: readonly StrokePoint[]): Span | null {
  if (points.length === 0) return null;
  let top = points[0].y;
  let bottom = top;
  for (const point of points) {
    if (point.y < top) top = point.y;
    if (point.y > bottom) bottom = point.y;
  }
  return { top, bottom };
}

/**
 * The rows a band picks, in order. A finger drag picks from the row it was held on to the row under
 * the finger. A loop picks each row whose middle it covers, so its edges may graze the lines above
 * and below; a loop too thin to cover any middle (a short tick on one line) picks the row it touches.
 */
export function rowsInBand<Row extends CodeRowBox>(rows: readonly Row[], band: CodeBand): Row[] {
  if (band.pick === "touched") {
    return rows.filter((row) => row.top <= band.bottom && row.top + row.height > band.top);
  }
  const covered = rows.filter((row) => {
    const middle = row.top + row.height / 2;
    return middle >= band.top && middle <= band.bottom;
  });
  if (covered.length > 0) return covered;
  const middle = (band.top + band.bottom) / 2;
  const touched = rows.find((row) => middle >= row.top && middle < row.top + row.height);
  return touched ? [touched] : [];
}

/** Where rows sit, with rows that touch joined into one stretch. Rows come in order. */
export function rowStretches(rows: readonly CodeRowBox[]): Span[] {
  const stretches: Span[] = [];
  for (const row of rows) {
    const bottom = row.top + row.height;
    const last = stretches.at(-1);
    // Measured rows are rounded to the screen's pixels, so neighbors can sit a fraction apart.
    if (last && row.top - last.bottom < 1) last.bottom = bottom;
    else stretches.push({ top: row.top, bottom });
  }
  return stretches;
}

function numberSpan(numbers: readonly number[]): string {
  const first = Math.min(...numbers);
  const last = Math.max(...numbers);
  return first === last ? `line ${first}` : `lines ${first}-${last}`;
}

/** "line 40", "lines 40-46", or "removed lines 12-14" when only removed lines were circled. */
export function codeNoteRange(lines: readonly CodeNoteLine[]): string {
  const current: number[] = [];
  const removed: number[] = [];
  for (const line of lines) {
    if (line.number === null) continue;
    if (line.kind === "remove") removed.push(line.number);
    else current.push(line.number);
  }
  if (current.length > 0) return numberSpan(current);
  if (removed.length > 0) return `removed ${numberSpan(removed)}`;
  return "";
}

const DIFF_PREFIX: Record<CodeNoteLineKind, string> = { add: "+", remove: "-", context: " " };

function fenceLanguage(target: CodeNoteTarget): string {
  if (target.source === "diff") return "diff";
  const extension = /\.([A-Za-z0-9]+)$/.exec(target.path)?.[1];
  return extension ? extension.toLowerCase() : "";
}

/**
 * The note as the agent reads it: where, what the person wrote, then the lines in a fence. A fence
 * one backtick longer than any run in the code keeps the code from closing it.
 */
export function formatCodeNote(input: { target: CodeNoteTarget; note: string }): string {
  const { target } = input;
  const range = codeNoteRange(target.lines);
  const heading = range ? `${target.path} ${range}:` : `${target.path}:`;
  const shown = target.lines.slice(0, CODE_NOTE_MAX_LINES);
  const code = shown.map((line) =>
    target.source === "diff" ? `${DIFF_PREFIX[line.kind]}${line.text}` : line.text,
  );
  const hidden = target.lines.length - shown.length;
  if (hidden > 0) code.push(`… ${hidden} more lines`);
  const backtickRuns = code.map(longestBacktickRun);
  const longestRun = Math.max(2, ...backtickRuns);
  const fence = "`".repeat(longestRun + 1);
  const note = input.note.trim();
  const parts = [heading];
  if (note) parts.push(note);
  parts.push(`${fence}${fenceLanguage(target)}\n${code.join("\n")}\n${fence}`);
  return parts.join("\n");
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  let run = 0;
  for (const character of text) {
    run = character === "`" ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  return longest;
}

/** The draft with one more note at its end, a blank line after what was there. */
export function appendCodeNote(draft: string, note: string): string {
  const kept = draft.trimEnd();
  return kept ? `${kept}\n\n${note}` : note;
}
