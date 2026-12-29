import type { RunGitCommand } from "./run-git-command.js";

const READ_ONLY_GIT_ENV = { GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } as const;
const STAGE_TIMEOUT_MS = 120_000;
const NEW_FILES_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The names one reply carries. A folder over this budget is counted, and cannot be picked. */
export const MAX_LISTED_NEW_FILES = 5_000;

export interface NewFilesFolder {
  /** Relative to the worktree root; empty for the root itself. */
  path: string;
  fileCount: number;
  /** Every name in the folder, or none when they did not fit. */
  files: string[];
}

export interface CommitChanges {
  /** Changed, deleted and staged files, which every commit of all changes takes. */
  changedFileCount: number;
  newFolders: NewFilesFolder[];
}

/**
 * The files Git does not know yet and does not ignore. A nested repository is one entry that ends
 * in a slash. Git lists only what lies under its cwd, so this needs the worktree root.
 */
async function listNewFiles(runGit: RunGitCommand, worktreeRoot: string): Promise<string[]> {
  const { stdout, truncated } = await runGit(["ls-files", "-z", "--others", "--exclude-standard"], {
    cwd: worktreeRoot,
    envOverlay: READ_ONLY_GIT_ENV,
    maxOutputBytes: NEW_FILES_MAX_OUTPUT_BYTES,
  });
  if (truncated) {
    throw new Error(
      "There are too many new files here to list. Add the ones you never commit to .gitignore.",
    );
  }
  return stdout.split("\0").filter(Boolean);
}

/** Directories that hold nothing Git knows, each ending in a slash. */
async function listNewDirectories(
  runGit: RunGitCommand,
  worktreeRoot: string,
): Promise<Set<string>> {
  const { stdout } = await runGit(
    ["ls-files", "-z", "--others", "--exclude-standard", "--directory"],
    {
      cwd: worktreeRoot,
      envOverlay: READ_ONLY_GIT_ENV,
      maxOutputBytes: NEW_FILES_MAX_OUTPUT_BYTES,
    },
  );
  return new Set(stdout.split("\0").filter((path) => path.endsWith("/")));
}

async function countChangedFiles(runGit: RunGitCommand, worktreeRoot: string): Promise<number> {
  const { stdout } = await runGit(
    // Staging does not record a submodule whose own files are dirty, only one on another commit.
    ["status", "--porcelain=v2", "-z", "--untracked-files=no", "--ignore-submodules=dirty"],
    {
      cwd: worktreeRoot,
      envOverlay: READ_ONLY_GIT_ENV,
      maxOutputBytes: NEW_FILES_MAX_OUTPUT_BYTES,
    },
  );
  const entries = stdout.split("\0");
  let count = 0;
  for (let index = 0; index < entries.length; index++) {
    if (!entries[index]) continue;
    count += 1;
    // A rename carries its old path as the next entry.
    if (entries[index].startsWith("2 ")) index += 1;
  }
  return count;
}

/** The outermost new directory that holds the file, or else the directory it lies in. */
function newFolderOf(file: string, newDirectories: ReadonlySet<string>): string {
  let parentEnd = 0;
  for (let end = file.indexOf("/"); end !== -1; end = file.indexOf("/", end + 1)) {
    if (newDirectories.has(file.slice(0, end + 1))) return file.slice(0, end);
    parentEnd = end;
  }
  return file.slice(0, parentEnd);
}

function groupNewFiles(
  files: readonly string[],
  newDirectories: ReadonlySet<string>,
): NewFilesFolder[] {
  const filesByFolder = new Map<string, string[]>();
  for (const file of files) {
    const folder = newFolderOf(file, newDirectories);
    const siblings = filesByFolder.get(folder);
    if (siblings) siblings.push(file);
    else filesByFolder.set(folder, [file]);
  }
  // The smallest folders are listed first, so one huge folder cannot hide the names of the rest.
  let budget = MAX_LISTED_NEW_FILES;
  return [...filesByFolder]
    .sort(([, left], [, right]) => left.length - right.length)
    .map(([path, folderFiles]): NewFilesFolder => {
      const listed = folderFiles.length <= budget;
      if (listed) budget -= folderFiles.length;
      return { path, fileCount: folderFiles.length, files: listed ? folderFiles : [] };
    })
    .sort((left, right) => (left.path < right.path ? -1 : 1));
}

export async function readCommitChanges(
  runGit: RunGitCommand,
  worktreeRoot: string,
): Promise<CommitChanges> {
  const [files, newDirectories, changedFileCount] = await Promise.all([
    listNewFiles(runGit, worktreeRoot),
    listNewDirectories(runGit, worktreeRoot),
    countChangedFiles(runGit, worktreeRoot),
  ]);
  return { changedFileCount, newFolders: groupNewFiles(files, newDirectories) };
}

/** Refuses every path that Git does not list as a new file of this worktree right now. */
export async function requireNewFiles(
  runGit: RunGitCommand,
  worktreeRoot: string,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return;
  const newFiles = new Set(await listNewFiles(runGit, worktreeRoot));
  const unknown = paths.find((path) => !newFiles.has(path));
  if (unknown !== undefined) {
    throw new Error(`Nothing was committed: ${JSON.stringify(unknown)} is no longer a new file.`);
  }
}

/** `update-index` takes exact paths: no patterns, and a directory never stands for its files. */
export async function stageNewFiles(
  runGit: RunGitCommand,
  worktreeRoot: string,
  paths: readonly string[],
): Promise<void> {
  if (paths.length === 0) return;
  await runGit(["update-index", "--add", "-z", "--stdin"], {
    cwd: worktreeRoot,
    input: paths.map((path) => `${path.replace(/\/$/, "")}\0`).join(""),
    timeout: STAGE_TIMEOUT_MS,
  });
}
