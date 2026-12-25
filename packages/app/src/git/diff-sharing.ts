import { replaceEqualDeep } from "@tanstack/react-query";
import type { ChangedFile, CheckoutDiffSnapshot } from "./diff-snapshot";
import type { ParsedDiffFile } from "@getpaseo/protocol/messages";

type DiffPayload = CheckoutDiffSnapshot;

/** File identity owns text-model reuse. Never reconstruct the hunk/token graph. */
export function retainDiffFiles(previous: ChangedFile[], incoming: ChangedFile[]): ChangedFile[] {
  if (previous === incoming) return previous;
  const byPath = new Map(previous.map((file) => [file.path, file]));
  let unchanged = previous.length === incoming.length;
  const files = incoming.map((file, index) => {
    const old = byPath.get(file.path);
    const retained = old && equalFile(old, file) ? old : file;
    unchanged &&= retained === previous[index];
    return retained;
  });
  return unchanged ? previous : files;
}

export function shareCheckoutDiff(previous: unknown, incoming: unknown): DiffPayload {
  const next = incoming as DiffPayload;
  const old = previous as DiffPayload | undefined;
  if (!old || old === next) return next;
  if (keepsShowing(old, next)) return old;
  const files = retainDiffFiles(old.files, next.files);
  const error = replaceEqualDeep(old.error, next.error);
  return files === old.files &&
    error === old.error &&
    old.cwd === next.cwd &&
    old.requestId === next.requestId &&
    old.entries === next.entries &&
    old.diffTooLarge === next.diffTooLarge
    ? old
    : { ...next, files, error };
}

/**
 * A new subscription announces its entries before the bodies arrive. That is progress on the first
 * load only: once a diff has settled it stays on screen until the next revision commits, so an
 * unchanged diff never repaints. A load that starts over (the files changed, the connection came
 * back) likewise waits until it has every file the old one showed. For a closed panel there is
 * nothing to repaint, so there what is out of date goes at once: a settled diff, an earlier load
 * whose files are no longer on the first screen, or an error.
 */
function keepsShowing(old: DiffPayload, next: DiffPayload): boolean {
  if (!isLoadingSnapshot(next)) return false;
  if (next.isFirstScreenOnly) return !isOutdated(old, next);
  return !isLoadingSnapshot(old) || wouldHideArrivedFile(old, next);
}

/** Whether the list, or a file that is here, says something else than what is shown. */
function isOutdated(shown: DiffPayload, ahead: DiffPayload): boolean {
  return (
    shown.error !== null ||
    shown.files.length !== ahead.files.length ||
    ahead.files.some((file, index) => {
      const old = shown.files[index]!;
      return file.isArriving
        ? old.path !== file.path ||
            old.additions !== file.additions ||
            old.deletions !== file.deletions
        : !equalFile(old, file);
    })
  );
}

function isLoadingSnapshot(payload: DiffPayload): boolean {
  return payload.entries !== undefined;
}

function wouldHideArrivedFile(old: DiffPayload, next: DiffPayload): boolean {
  const shown = new Set(old.files.filter((file) => !file.isArriving).map((file) => file.path));
  return next.files.some((file) => file.isArriving && shown.has(file.path));
}

export function shareCommitFileDiff(
  previous: unknown,
  incoming: unknown,
): { file: ParsedDiffFile | null } {
  const next = incoming as { file: ParsedDiffFile | null };
  const old = previous as typeof next | undefined;
  return old &&
    (old.file === next.file || (old.file && next.file && equalFile(old.file, next.file)))
    ? old
    : next;
}

function equalFile(left: ChangedFile, right: ChangedFile): boolean {
  if (left === right) return true;
  if (
    left.path !== right.path ||
    left.isArriving !== right.isArriving ||
    left.oldPath !== right.oldPath ||
    left.status !== right.status ||
    left.isNew !== right.isNew ||
    left.isDeleted !== right.isDeleted ||
    left.additions !== right.additions ||
    left.deletions !== right.deletions ||
    left.hunks.length !== right.hunks.length
  )
    return false;
  for (let h = 0; h < left.hunks.length; h++) {
    const a = left.hunks[h]!;
    const b = right.hunks[h]!;
    if (a === b) continue;
    if (
      a.oldStart !== b.oldStart ||
      a.oldCount !== b.oldCount ||
      a.newStart !== b.newStart ||
      a.newCount !== b.newCount ||
      a.lines.length !== b.lines.length
    )
      return false;
    if (!equalLines(a.lines, b.lines)) return false;
  }
  return true;
}

function equalLines(
  left: ParsedDiffFile["hunks"][number]["lines"],
  right: ParsedDiffFile["hunks"][number]["lines"],
): boolean {
  for (let l = 0; l < left.length; l++) {
    const x = left[l]!;
    const y = right[l]!;
    if (x === y) continue;
    if (x.type !== y.type || x.content !== y.content) return false;
    if (x.tokens === y.tokens) continue;
    if (!x.tokens || !y.tokens || x.tokens.length !== y.tokens.length) return false;
    for (let t = 0; t < x.tokens.length; t++) {
      const p = x.tokens[t]!;
      const q = y.tokens[t]!;
      if (p.text !== q.text || p.style !== q.style) return false;
    }
  }
  return true;
}
