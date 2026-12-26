import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { GitCommandResult, RunGitCommand } from "./run-git-command.js";

// Git takes an ignored file for one that can be made again, and writes over it without a word. The
// ones that matter most cannot: `.env`, keys, a local database. So an action that lets git write
// files asks here first. Where git has a flag for it (`--no-overwrite-ignore` on checkout and on a
// fast-forward), the action passes that too: it also covers a file that appears after this check.

const READ_ONLY = { GIT_OPTIONAL_LOCKS: "0" };
const NAMED_FILES = 3;
const PATHS_PER_COMMAND = 500;

export class IgnoredFileInTheWayError extends Error {
  readonly files: readonly string[];

  constructor(files: readonly string[], cwd: string) {
    const named = files.slice(0, NAMED_FILES).join(", ");
    const more = files.length > NAMED_FILES ? ` and ${files.length - NAMED_FILES} more` : "";
    super(
      `Nothing was changed: this would overwrite ${named}${more} in ${cwd}, which git ignores and has no copy of. Move or rename it, then try again.`,
    );
    this.name = "IgnoredFileInTheWayError";
    this.files = files;
  }
}

interface Checkout {
  /** The top of the worktree. */
  root: string;
  runGit: RunGitCommand;
}

/** Before `git merge <commit>`, with or without `--squash`. */
export async function assertMergeKeepsIgnoredFiles(
  checkout: Checkout,
  commit: string,
): Promise<void> {
  await assertKeepsIgnoredFiles(checkout, await listFilesFromMerge(checkout, commit));
}

/** Before `git rebase <commit>`. */
export async function assertRebaseKeepsIgnoredFiles(
  checkout: Checkout,
  commit: string,
): Promise<void> {
  // It writes the files of `commit`, then those of each commit it replays: also one that a later
  // commit took out again.
  const replayed = await readPaths(checkout, [
    "log",
    "--format=",
    ...PATHS_ONLY,
    "--diff-filter=d",
    "HEAD",
    "--not",
    commit,
  ]);
  await assertKeepsIgnoredFiles(checkout, [
    ...(await listAddedFiles(checkout, "HEAD", commit)),
    ...replayed,
  ]);
}

/** Before `git stash apply` or `pop`. */
export async function assertStashKeepsIgnoredFiles(
  checkout: Checkout,
  stash: string,
): Promise<void> {
  await assertKeepsIgnoredFiles(checkout, await listAddedFiles(checkout, `${stash}^1`, stash));
}

const PATHS_ONLY = ["--name-only", "-z", "--no-renames", "--no-relative", "--no-ext-diff"];

async function listAddedFiles(checkout: Checkout, from: string, to: string): Promise<string[]> {
  return readPaths(checkout, ["diff", ...PATHS_ONLY, "--diff-filter=A", from, to, "--"]);
}

async function listFilesFromMerge(checkout: Checkout, commit: string): Promise<string[]> {
  const { root, runGit } = checkout;
  // The merge itself, without the worktree. It knows what no comparison of two commits shows, like
  // our file that follows a folder they renamed.
  const merge = await runGit(["merge-tree", "--write-tree", "--no-messages", "HEAD", commit], {
    cwd: root,
    timeout: 120_000,
    envOverlay: READ_ONLY,
    acceptExitCodes: [0, 1, 128, 129],
  });
  if (merge.exitCode === 0 || merge.exitCode === 1) {
    return listAddedFiles(checkout, "HEAD", merge.stdout.split("\n", 1)[0] ?? "");
  }
  // Before 2.38 git cannot do that. 128 below is a history with no commit in common: git refuses it.
  return readPaths(
    checkout,
    ["diff", ...PATHS_ONLY, "--diff-filter=d", `HEAD...${commit}`, "--"],
    [0, 128],
  );
}

async function assertKeepsIgnoredFiles(
  { root, runGit }: Checkout,
  written: readonly string[],
): Promise<void> {
  const present = await findPresent(root, written);
  const ignored: string[] = [];
  for (let start = 0; start < present.length; start += PATHS_PER_COMMAND) {
    ignored.push(
      ...(await readPaths({ root, runGit }, [
        "--literal-pathspecs",
        "ls-files",
        "--others",
        "--ignored",
        "--exclude-standard",
        "-z",
        "--",
        ...present.slice(start, start + PATHS_PER_COMMAND),
      ])),
    );
  }
  if (ignored.length > 0) throw new IgnoredFileInTheWayError(ignored, root);
}

/** What is on disk where git would write: the path itself, or a file where it needs a folder. */
async function findPresent(root: string, paths: readonly string[]): Promise<string[]> {
  const kinds = new Map<string, "none" | "folder" | "file">();
  const readKind = async (path: string) => {
    const known = kinds.get(path);
    if (known) return known;
    const stats = await lstat(join(root, path)).catch(() => null);
    const other = stats?.isDirectory() ? "folder" : "file";
    const kind = stats ? other : "none";
    kinds.set(path, kind);
    return kind;
  };
  const present = new Set<string>();
  for (const path of paths) {
    let end = path.indexOf("/");
    let kind = await readKind(end === -1 ? path : path.slice(0, end));
    while (end !== -1 && kind === "folder") {
      end = path.indexOf("/", end + 1);
      kind = await readKind(end === -1 ? path : path.slice(0, end));
    }
    if (kind !== "none") present.add(end === -1 ? path : path.slice(0, end));
  }
  return [...present];
}

async function readPaths(
  { root, runGit }: Checkout,
  args: string[],
  acceptExitCodes = [0],
): Promise<string[]> {
  const result: GitCommandResult = await runGit(args, {
    cwd: root,
    timeout: 120_000,
    envOverlay: READ_ONLY,
    acceptExitCodes,
  });
  if (result.truncated) throw new Error("Too many files to check for ignored ones in the way");
  // `log -z` starts the first path of a commit on a new line.
  return result.stdout
    .split("\0")
    .map((path) => path.replace(/^\n/, ""))
    .filter(Boolean);
}
