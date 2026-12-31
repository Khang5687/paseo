import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunGitCommand } from "./run-git-command.js";

// A merge, rebase, cherry-pick or revert that waits for someone to finish it. The conflicts solved
// so far exist only in it, so an action that would cancel or drop one refuses to start, and an
// action that cleans up after itself cancels only what it started.

export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert" | "patch series";

export class OpenGitOperationError extends Error {
  readonly operation: GitOperation;

  constructor(operation: GitOperation, cwd: string) {
    super(
      `Nothing was changed: a ${operation} is still open in ${cwd}. Finish it or cancel it, then try again.`,
    );
    this.name = "OpenGitOperationError";
    this.operation = operation;
  }
}

interface GitCheckout {
  cwd: string;
  gitDir: string;
  runGit: RunGitCommand;
}

export async function assertNoOpenGitOperation(checkout: GitCheckout): Promise<void> {
  const operation = await readOpenGitOperation(checkout);
  if (operation) throw new OpenGitOperationError(operation, checkout.cwd);
}

async function readOpenGitOperation({
  cwd,
  gitDir,
  runGit,
}: GitCheckout): Promise<GitOperation | null> {
  // A rebase stopped at a conflict can also have a MERGE_HEAD or CHERRY_PICK_HEAD of its own.
  if (await exists(join(gitDir, "rebase-merge"))) return "rebase";
  if (await exists(join(gitDir, "rebase-apply"))) {
    return (await exists(join(gitDir, "rebase-apply", "applying"))) ? "patch series" : "rebase";
  }
  if (await exists(join(gitDir, "MERGE_HEAD"))) return "merge";
  // Git keeps these two with its refs, which are not files in every repository.
  const [cherryPick, revert] = await Promise.all(
    ["CHERRY_PICK_HEAD", "REVERT_HEAD"].map((ref) =>
      runGit(["rev-parse", "--verify", "--quiet", ref], {
        cwd,
        envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
        acceptExitCodes: [0, 1],
      }),
    ),
  );
  if (cherryPick.exitCode === 0) return "cherry-pick";
  if (revert.exitCode === 0) return "revert";
  // Between two commits of a series only the list of what is left says that it is open.
  const [next] = await readLines(join(gitDir, "sequencer", "todo"));
  if (!next) return null;
  return next.startsWith("revert") ? "revert" : "cherry-pick";
}

/** Git can add what the user staged to a squash, and nothing tells the two apart afterwards. */
export async function assertNothingStaged({
  cwd,
  runGit,
}: Omit<GitCheckout, "gitDir">): Promise<void> {
  const { exitCode } = await runGit(["diff", "--cached", "--quiet", "--ignore-submodules=none"], {
    cwd,
    envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
    acceptExitCodes: [0, 1],
  });
  if (exitCode === 0) return;
  throw new Error(
    `Nothing was changed: files are staged in ${cwd}. Commit or unstage them, then try again.`,
  );
}

/**
 * Cancels the merge or rebase that stopped at a conflict, but only one that brings in what one of
 * `revisions` names: an agent or a terminal may have opened another in the same checkout meanwhile.
 */
export async function cancelOwnGitOperation(
  { cwd, gitDir, runGit }: GitCheckout,
  revisions: readonly string[],
): Promise<void> {
  // An annotated tag has an id of its own. Git writes that id in some places and the id of the
  // commit in others.
  const toCommit = async (revision: string): Promise<string | null> => {
    try {
      const { stdout } = await runGit(
        ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`],
        { cwd, envOverlay: { GIT_OPTIONAL_LOCKS: "0" } },
      );
      return stdout.trim();
    } catch {
      return null;
    }
  };
  const [rebasedOnto] = [
    ...(await readLines(join(gitDir, "rebase-merge", "onto"))),
    ...(await readLines(join(gitDir, "rebase-apply", "onto"))),
  ];
  const merged = await readLines(join(gitDir, "MERGE_HEAD"));
  const incoming = rebasedOnto ? [rebasedOnto] : merged;
  if (incoming.length === 0) return;
  const own = await Promise.all(revisions.map(toCommit));
  const opened = await Promise.all(incoming.map(toCommit));
  if (!opened.every((commit) => commit !== null && own.includes(commit))) return;
  try {
    await runGit([rebasedOnto ? "rebase" : "merge", "--abort"], { cwd, timeout: 120_000 });
  } catch {
    // The error that stopped the action says more than this one.
  }
}

/**
 * Takes back a squash that stopped at a conflict. Only after `assertNothingStaged`: all that is
 * staged now then came from the squash, and changes in other files stay as they are.
 */
export async function cancelConflictedSquash({
  cwd,
  runGit,
}: Omit<GitCheckout, "gitDir">): Promise<void> {
  try {
    // `merge --abort` knows no squash. With merge.autostash git put the user's own changes aside,
    // and the reset moves them to the stash.
    const readStash = async (ref: string): Promise<string> => {
      const { stdout } = await runGit(["rev-parse", "--verify", "--quiet", ref], {
        cwd,
        envOverlay: { GIT_OPTIONAL_LOCKS: "0" },
        acceptExitCodes: [0, 1],
      });
      return stdout.trim();
    };
    const autostash = await readStash("MERGE_AUTOSTASH");
    await runGit(["reset", "--merge"], { cwd, timeout: 120_000 });
    if (!autostash) return;
    // All worktrees share one list of stashes, so the newest can be someone else's by now.
    await runGit(["stash", "apply", autostash], { cwd, timeout: 120_000 });
    if ((await readStash("refs/stash")) === autostash) {
      await runGit(["stash", "drop"], { cwd, timeout: 120_000 });
    }
  } catch {
    // The conflict that stopped the squash says more than this error.
  }
}

/** A squash has no merge open, but it can have put changes aside. */
export async function readOpenMerge(
  gitDir: string,
): Promise<{ isOpen: boolean; hasAutostash: boolean }> {
  const [isOpen, hasAutostash] = await Promise.all(
    ["MERGE_HEAD", "MERGE_AUTOSTASH"].map((name) => exists(join(gitDir, name))),
  );
  return { isOpen, hasAutostash };
}

/** The commits the last fetch in this checkout got for merging. */
export async function readFetchedCommits(gitDir: string): Promise<string[]> {
  const lines = await readLines(join(gitDir, "FETCH_HEAD"));
  return lines
    .map((line) => line.split("\t"))
    .filter(([, use]) => use !== "not-for-merge")
    .map(([commit]) => commit);
}

function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function readLines(path: string): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean);
}
