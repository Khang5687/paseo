import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { GitCommandOptions, GitCommandResult, RunGitCommand } from "./run-git-command.js";

// Git takes an ignored file for one that can be made again, and writes over it without a word. The
// ones that matter most cannot: `.env`, keys, a local database. So an action that lets git write
// files asks here first. Where git has a flag for it (`--no-overwrite-ignore` on checkout and on a
// fast-forward), the action passes that too: it also covers a file that appears after this check.

const NAMED_FILES = 3;
/** Windows takes about 32,000 characters. */
const PATHS_PER_COMMAND = 100;

export class IgnoredFileInTheWayError extends Error {
  readonly files: readonly string[];

  constructor(files: readonly string[], cwd: string) {
    const named = files.slice(0, NAMED_FILES).join(", ");
    const more = files.length > NAMED_FILES ? ` and ${files.length - NAMED_FILES} more` : "";
    super(
      `Nothing was changed: this would overwrite ${named}${more} in ${cwd}, and git has no copy of what is there. Move or rename it, then try again.`,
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
  await refuseToOverwrite(checkout, await listFilesFromMerge(checkout, commit), IGNORED);
}

/** Before `git stash apply` or `pop`: git merges the stash, from the commit it was made on. */
export async function assertStashKeepsIgnoredFiles(
  checkout: Checkout,
  stash: string,
): Promise<void> {
  const written = await listFilesFromMerge(checkout, stash, `${stash}^1`);
  await refuseToOverwrite(checkout, written, IGNORED);
}

/** Before `git rebase <commit>`. */
export async function assertRebaseKeepsIgnoredFiles(
  checkout: Checkout,
  commit: string,
): Promise<void> {
  const count = async (...args: string[]) =>
    Number((await run(checkout, ["rev-list", "--count", ...args])).stdout);
  const hasNews = (await count(`HEAD..${commit}`)) > 0;
  // Git also takes out a commit that was on the remote and was dropped there.
  const fork = await run(checkout, ["merge-base", "--fork-point", "@{upstream}", "HEAD"], {
    acceptExitCodes: [0, 1, 128],
  });
  const forkPoint = fork.stdout.trim();
  const hasDropped = forkPoint !== "" && (await count(`${commit}..${forkPoint}`)) > 0;
  // With nothing new git leaves the commits as they are, unless there is one to take out.
  if (!hasNews && !hasDropped && (await count("--merges", `${commit}..HEAD`)) === 0) return;
  // It writes the files of `commit`, then those of each commit it replays: also one that a later
  // commit took out again.
  const replayed = await run(checkout, ["rev-list", "--no-merges", `${commit}..HEAD`]);
  const written = [
    ...(await listDifferentFiles(checkout, "A", ["HEAD", commit])),
    ...(await listFilesFromMerge(checkout, commit)),
    ...(await listDifferentFiles(checkout, "d", ["--root", "--no-commit-id", "--stdin"], {
      input: replayed.stdout,
    })),
  ];
  // One of these commits can bring the rule that ignores a file, right before another writes it.
  await refuseToOverwrite(checkout, written, UNTRACKED);
}

/** The files that a merge of `commit` into HEAD writes and HEAD does not have. */
async function listFilesFromMerge(
  checkout: Checkout,
  commit: string,
  base?: string,
): Promise<string[]> {
  // The merge itself, without the worktree. It knows what no comparison of two commits shows, like
  // our file that follows a folder they renamed.
  const merge = await run(
    checkout,
    [
      "merge-tree",
      "--write-tree",
      "--no-messages",
      "-z",
      ...(base ? [`--merge-base=${base}`] : []),
      "HEAD",
      commit,
    ],
    { acceptExitCodes: [0, 1, 128, 129] },
  );
  // A merge driver of the user's own can print anything before it, also an id. Only git's ends in NUL.
  const [printed] = merge.stdout.split("\0", 1);
  const [tree] = printed.match(/([0-9a-f]{64}|[0-9a-f]{40})$/) ?? [];
  if (tree && merge.exitCode !== null && merge.exitCode <= 1) {
    return listDifferentFiles(checkout, "A", ["HEAD", tree]);
  }
  // Git before 2.38 cannot do that, nor before 2.40 with a base.
  const from =
    base ??
    (
      await run(checkout, ["merge-base", "HEAD", commit], { acceptExitCodes: [0, 1] })
    ).stdout.trim();
  // With no commit in common git refuses the merge.
  return from ? listDifferentFiles(checkout, "d", [from, commit]) : [];
}

const IGNORED = ["--ignored", "--exclude-standard"];
const UNTRACKED: string[] = [];

async function refuseToOverwrite(
  checkout: Checkout,
  written: readonly string[],
  which: readonly string[],
): Promise<void> {
  const paths = await findPresent(checkout.root, written);
  const inTheWay: string[] = [];
  for (let start = 0; start < paths.length; start += PATHS_PER_COMMAND) {
    const { stdout } = await run(checkout, [
      "--literal-pathspecs",
      "ls-files",
      "--others",
      ...which,
      "-z",
      "--",
      ...paths.slice(start, start + PATHS_PER_COMMAND),
    ]);
    inTheWay.push(...splitPaths(stdout));
  }
  if (inTheWay.length > 0) throw new IgnoredFileInTheWayError(inTheWay, checkout.root);
}

/** What is on disk where git would write: the path itself, or a file where it needs a folder. */
async function findPresent(root: string, written: readonly string[]): Promise<string[]> {
  const kinds = new Map<string, "none" | "file" | "folder">();
  const readKind = async (path: string) => {
    const known = kinds.get(path);
    if (known) return known;
    const stats = await lstat(join(root, path)).catch(() => null);
    const present = stats?.isDirectory() ? "folder" : "file";
    const kind = stats ? present : "none";
    kinds.set(path, kind);
    return kind;
  };
  const present = new Set<string>();
  for (const path of written) {
    for (let end = path.indexOf("/"); ; end = path.indexOf("/", end + 1)) {
      const part = end === -1 ? path : path.slice(0, end);
      const kind = await readKind(part);
      if (kind === "none") break;
      if (end === -1 || kind === "file") {
        present.add(part);
        break;
      }
    }
  }
  return [...present];
}

async function listDifferentFiles(
  checkout: Checkout,
  filter: "A" | "d",
  commits: string[],
  options?: Pick<GitCommandOptions, "input">,
): Promise<string[]> {
  const { stdout } = await run(
    checkout,
    ["diff-tree", "-r", "--name-only", "-z", "--no-renames", `--diff-filter=${filter}`, ...commits],
    options,
  );
  return splitPaths(stdout);
}

function splitPaths(stdout: string): string[] {
  return stdout.split("\0").filter(Boolean);
}

async function run(
  { root, runGit }: Checkout,
  args: string[],
  options?: Pick<GitCommandOptions, "acceptExitCodes" | "input">,
): Promise<GitCommandResult> {
  const result = await runGit(args, {
    cwd: root,
    timeout: 120_000,
    envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
    ...options,
  });
  if (result.truncated) throw new Error("Too many files to look for ignored ones in the way");
  return result;
}
