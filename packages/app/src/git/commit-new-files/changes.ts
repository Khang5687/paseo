import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

export interface NewFilesFolder {
  /** Relative to the repository root; empty for the root itself. */
  path: string;
  fileCount: number;
  /** Every new file in the folder, or none when the host has too many to name. */
  files: string[];
}

export interface CommitChanges {
  /** Changed, deleted and staged files, which every commit takes. */
  changedFileCount: number;
  newFolders: NewFilesFolder[];
  /** An older host commits every new file, whatever the user picks. */
  hostPicksFiles: boolean;
  /** False when an older host has too many changes to name its new files. */
  newFilesNamed: boolean;
}

type CommitChangesClient = Pick<DaemonClient, "getCheckoutCommitChanges" | "getCheckoutDiff">;

export async function readCommitChanges(
  client: CommitChangesClient,
  cwd: string,
  hostPicksFiles: boolean,
): Promise<CommitChanges> {
  if (hostPicksFiles) {
    const { changedFileCount, newFolders, error } = await client.getCheckoutCommitChanges(cwd);
    if (error) throw new Error(error.message);
    return { changedFileCount, newFolders, hostPicksFiles, newFilesNamed: true };
  }
  // COMPAT(checkoutCommitNewFiles): the diff of an older daemon is the only list of its new files.
  // It counts staged new files too. Remove after 2027-06-29.
  const { files, diffTooLarge, error } = await client.getCheckoutDiff(cwd, { mode: "uncommitted" });
  // A diff over the host's limit arrives with an error as well.
  if (error && !diffTooLarge) throw new Error(error.message);
  const newFiles = files.filter((file) => file.isNew).map((file) => file.path);
  return {
    changedFileCount: files.length - newFiles.length,
    newFolders: groupByTopFolder(newFiles),
    hostPicksFiles,
    newFilesNamed: diffTooLarge !== true,
  };
}

function groupByTopFolder(files: readonly string[]): NewFilesFolder[] {
  const folders = new Map<string, NewFilesFolder>();
  for (const file of files) {
    const path = file.slice(0, Math.max(0, file.indexOf("/")));
    const folder = folders.get(path) ?? { path, fileCount: 0, files: [] };
    folder.fileCount += 1;
    folder.files.push(file);
    folders.set(path, folder);
  }
  return [...folders.values()];
}

export type Tick = boolean | "mixed";

export function tickOf(files: readonly string[], picked: ReadonlySet<string>): Tick {
  const count = files.reduce((total, file) => total + Number(picked.has(file)), 0);
  if (count === 0) return false;
  return count === files.length ? true : "mixed";
}

/** Ticks all the files, or clears them when every one is ticked already. */
export function togglePicked(
  picked: ReadonlySet<string>,
  files: readonly string[],
): ReadonlySet<string> {
  const next = new Set(picked);
  const clear = tickOf(files, picked) === true;
  for (const file of files) {
    if (clear) next.delete(file);
    else next.add(file);
  }
  return next;
}

/** A file name may hold line breaks and characters that reorder text. Show them as escapes. */
export function readablePath(path: string): string {
  return path.replace(
    /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
