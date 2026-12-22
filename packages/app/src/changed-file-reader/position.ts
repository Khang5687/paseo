import { orderCheckoutDiffFiles } from "@/git/diff-order";
import type { DiffFileHeader } from "@/git/diff-snapshot";

export interface ChangedFilePosition {
  /** Null once the open file has no changes left, such as after a commit. */
  file: DiffFileHeader | null;
  /** Counted from 1; null with no `file`. */
  current: number | null;
  total: number;
  previousPath: string | null;
  nextPath: string | null;
}

/** Where the open file sits in the Changes tree, read from top to bottom. */
export function resolveChangedFilePosition(
  files: DiffFileHeader[],
  path: string,
): ChangedFilePosition {
  const ordered = orderCheckoutDiffFiles(files);
  const index = ordered.findIndex((file) => file.path === path);
  return {
    file: ordered[index] ?? null,
    current: index === -1 ? null : index + 1,
    total: ordered.length,
    previousPath: ordered[index - 1]?.path ?? null,
    // With the open file gone (index -1) this is the first file, so reading can go on.
    nextPath: ordered[index + 1]?.path ?? null,
  };
}
