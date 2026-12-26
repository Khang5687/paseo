import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGitMutationService } from "../server/session/git-mutation/git-mutation-service.js";
import { createNoopWorkspaceGitService } from "../server/test-utils/workspace-git-service-stub.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import {
  mergeFromBase,
  mergeToBase,
  pullCurrentBranch,
  requireNoOpenGitOperation,
} from "./checkout-git.js";
import { type GitOperation, OpenGitOperationError } from "./git-open-operation.js";

let root: string;
/** On `feature`, behind its remote. */
let repo: string;
/** The same repository, with `main` checked out. */
let mainWorktree: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

/** Runs a git command that stops at a conflict. */
function stop(cwd: string, args: string[], input?: string): void {
  expect(spawnSync("git", args, { cwd, input }).status).not.toBe(0);
}

function commit(cwd: string, file: string, text: string): void {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", `${file}: ${text.trim()}`);
}

beforeEach(() => {
  root = createTempDirSync("open-operation-", { cleanup: "manual" });
  repo = join(root, "repo");
  mainWorktree = join(root, "main");
  git(root, "init", "-q", "--bare", "-b", "main", "remote.git");
  git(root, "init", "-q", "-b", "main", "repo");
  git(repo, "config", "user.email", "test@test.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "config", "gc.auto", "0");
  git(repo, "remote", "add", "origin", join(root, "remote.git"));
  commit(repo, "file.txt", "base\n");
  git(repo, "checkout", "-qb", "side");
  commit(repo, "file.txt", "side\n");
  commit(repo, "other.txt", "side\n");
  for (const branch of ["main", "feature"]) {
    git(repo, "checkout", "-q", ...(branch === "main" ? ["main"] : ["-b", branch, "main~2"]));
    commit(repo, "file.txt", `${branch} one\n`);
    commit(repo, "file.txt", `${branch} two\n`);
    commit(repo, "remote.txt", `${branch}\n`);
    git(repo, "push", "-q", "-u", "origin", branch);
    git(repo, "reset", "-q", "--hard", "HEAD~1");
  }
  git(repo, "worktree", "add", "-q", mainWorktree, "main");
});
afterEach(() => removeTempDirSync(root));

const OPEN: Record<GitOperation, (cwd: string) => void> = {
  merge: (cwd) => stop(cwd, ["merge", "side"]),
  rebase: (cwd) => stop(cwd, ["rebase", "side"]),
  "cherry-pick": (cwd) => stop(cwd, ["cherry-pick", "side~1", "side"]),
  revert: (cwd) => stop(cwd, ["revert", "--no-edit", "HEAD~1"]),
  "patch series": (cwd) =>
    stop(cwd, ["am", "-3"], git(cwd, "format-patch", "-1", "--stdout", "side~1")),
};
const OPERATIONS = Object.keys(OPEN) as GitOperation[];

function solve(cwd: string): void {
  writeFileSync(join(cwd, "file.txt"), "an hour of work\n");
  git(cwd, "add", "file.txt");
}

/** All that git and the disk hold of what is open. */
function everything(cwd: string) {
  const gitDir = git(cwd, "rev-parse", "--absolute-git-dir").trim();
  return {
    head: readFileSync(join(gitDir, "HEAD"), "utf8"),
    refs: git(cwd, "for-each-ref", "refs/heads", "refs/stash"),
    index: git(cwd, "ls-files", "--stage"),
    status: git(cwd, "status", "--porcelain"),
    text: readFileSync(join(cwd, "file.txt"), "utf8"),
    open: ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "rebase-merge"]
      .concat("rebase-apply")
      .filter((name) => existsSync(join(gitDir, name))),
  };
}

const branches = createGitMutationService({
  workspaceGitService: {
    ...createNoopWorkspaceGitService(),
    validateBranchRef: async (_cwd, name) => ({ kind: "local", name }),
    hasLocalBranch: async () => false,
  },
  logger: pino({ level: "silent" }),
});

interface Action {
  run: () => Promise<unknown>;
  /** Where git works for this action. */
  checkout: () => string;
}
const ACTIONS: Record<string, Action> = {
  pull: { run: () => pullCurrentBranch(repo), checkout: () => repo },
  "update from base": {
    run: () => mergeFromBase(repo, { baseRef: "main" }),
    checkout: () => repo,
  },
  "update from base over local changes": {
    run: () => mergeFromBase(repo, { baseRef: "main", requireCleanTarget: false }),
    checkout: () => repo,
  },
  "merge into base": {
    run: () => mergeToBase(repo, { baseRef: "main" }),
    checkout: () => mainWorktree,
  },
  "squash into base": {
    run: () => mergeToBase(repo, { baseRef: "main", mode: "squash" }),
    checkout: () => mainWorktree,
  },
  "switch branch": {
    run: () => branches.checkoutExistingBranch(repo, "side"),
    checkout: () => repo,
  },
  "new branch": {
    run: () =>
      branches.createBranchFromBase({ cwd: repo, baseBranch: "side", newBranchName: "new" }),
    checkout: () => repo,
  },
};

describe.each(Object.entries(ACTIONS))("rule: %s leaves alone what is open", (_name, action) => {
  it.each(OPERATIONS)("%s", async (operation) => {
    const cwd = action.checkout();
    OPEN[operation](cwd);
    for (const isSolved of [false, true]) {
      if (isSolved) solve(cwd);
      const before = everything(cwd);
      const error = await action.run().catch((reason: unknown) => reason);
      // Git itself keeps a branch that is being rebased in another worktree.
      const isGuardedByGit = cwd === mainWorktree && operation === "rebase";
      if (isGuardedByGit) expect(String(error)).toContain("fatal: 'main' is already used");
      else expect(error).toEqual(new OpenGitOperationError(operation, cwd));
      expect(everything(cwd)).toEqual(before);
    }
  });
});

it("says in plain words what is open and where", async () => {
  OPEN.merge(repo);
  await expect(pullCurrentBranch(repo)).rejects.toThrow(
    `Nothing was changed: a merge is still open in ${repo}. Finish it or cancel it, then try again.`,
  );
});

it("merges into a base in the same checkout only when nothing is open there", async () => {
  git(repo, "worktree", "remove", mainWorktree);
  OPEN.merge(repo);
  solve(repo);
  const before = everything(repo);
  await expect(mergeToBase(repo, { baseRef: "main" })).rejects.toThrow(OpenGitOperationError);
  expect(everything(repo)).toEqual(before);
});

it("sees a cherry-pick that waits between two of its commits", async () => {
  OPEN["cherry-pick"](repo);
  solve(repo);
  git(repo, "commit", "-qm", "solved");
  await expect(requireNoOpenGitOperation(repo)).rejects.toThrow("a cherry-pick is still open");
  git(repo, "cherry-pick", "--continue");
  await requireNoOpenGitOperation(repo);
});

it.each(["false", "true"])(
  "cancels what this pull started at a conflict, with pull.rebase %s",
  async (rebase) => {
    git(repo, "config", "pull.rebase", rebase);
    commit(repo, "remote.txt", "mine\n");
    const before = everything(repo);
    await expect(pullCurrentBranch(repo)).rejects.toThrow();
    expect(everything(repo)).toEqual(before);
  },
);

it("cancels the merges it started itself at a conflict", async () => {
  const before = [everything(repo), everything(mainWorktree)];
  await expect(mergeFromBase(repo, { baseRef: "main" })).rejects.toThrow("Merge conflict");
  await expect(mergeToBase(repo, { baseRef: "main" })).rejects.toThrow("Merge conflict");
  expect([everything(repo), everything(mainWorktree)]).toEqual(before);
});

it("cancels its own merge of an annotated tag at a conflict", async () => {
  git(repo, "tag", "-am", "one", "v1", "side");
  const before = everything(repo);
  await expect(mergeFromBase(repo, { baseRef: "refs/tags/v1" })).rejects.toThrow("Merge conflict");
  expect(everything(repo)).toEqual(before);
});

it.each(["false", "true"])(
  "cancels its own pull of an annotated tag at a conflict, with pull.rebase %s",
  async (rebase) => {
    git(repo, "tag", "-am", "one", "v1", "side");
    git(repo, "push", "-q", "origin", "v1");
    git(repo, "config", "branch.feature.merge", "refs/tags/v1");
    git(repo, "config", "pull.rebase", rebase);
    const before = everything(repo);
    await expect(pullCurrentBranch(repo)).rejects.toThrow();
    expect(everything(repo)).toEqual(before);
  },
);

describe("rule: a squash into base that stops at a conflict leaves the base as it was", () => {
  const squash = () => mergeToBase(repo, { baseRef: "main", mode: "squash" });
  const mine = () => readFileSync(join(mainWorktree, "mine.txt"), "utf8");

  beforeEach(() => {
    commit(repo, "new.txt", "from the branch\n");
    commit(mainWorktree, "mine.txt", "committed\n");
    commit(mainWorktree, "staged.txt", "committed\n");
  });

  it("with changes of his own in other files", async () => {
    writeFileSync(join(mainWorktree, "mine.txt"), "changed\n");
    writeFileSync(join(mainWorktree, "untracked.txt"), "mine\n");
    const before = everything(mainWorktree);
    await expect(squash()).rejects.toThrow("Merge conflict");
    expect(everything(mainWorktree)).toEqual(before);
    expect(mine()).toBe("changed\n");
  });

  it("with changes that git put aside itself", async () => {
    git(repo, "config", "merge.autostash", "true");
    writeFileSync(join(mainWorktree, "mine.txt"), "changed\n");
    writeFileSync(join(mainWorktree, "staged.txt"), "staged\n");
    git(mainWorktree, "add", "staged.txt");
    const before = everything(mainWorktree);
    await expect(squash()).rejects.toThrow("Merge conflict");
    expect(everything(mainWorktree)).toEqual(before);
    expect(mine()).toBe("changed\n");
  });

  it("in the checkout of the branch itself, which goes back to the branch", async () => {
    git(repo, "worktree", "remove", mainWorktree);
    const before = everything(repo);
    await expect(squash()).rejects.toThrow("Merge conflict");
    expect(everything(repo)).toEqual(before);
  });

  it("with a squash of his own open there, before and after he solved it", async () => {
    stop(mainWorktree, ["merge", "--squash", "side"]);
    for (const isSolved of [false, true]) {
      if (isSolved) solve(mainWorktree);
      const before = everything(mainWorktree);
      await expect(squash()).rejects.toThrow();
      expect(everything(mainWorktree)).toEqual(before);
    }
  });

  it("with staged changes of his own and a branch with conflict in its name", async () => {
    git(repo, "branch", "-m", "conflict");
    writeFileSync(join(mainWorktree, "staged.txt"), "staged\n");
    git(mainWorktree, "add", "staged.txt");
    const before = everything(mainWorktree);
    await expect(squash()).rejects.toThrow();
    expect(everything(mainWorktree)).toEqual(before);
  });
});

describe.skipIf(process.platform === "win32")("while an action runs", () => {
  /** A script for git to call, which first runs `command` as someone else would, in `repo`. */
  function meanwhile(path: string, command: string, then: string): string {
    writeFileSync(
      path,
      `#!/bin/sh\n(unset $(git rev-parse --local-env-vars); git -C '${repo}' ${command}) >/dev/null 2>&1\n${then}\n`,
      { mode: 0o755 },
    );
    return path;
  }

  it.each(["merge", "rebase"])("leaves a %s that someone opened", async (operation) => {
    git(repo, "config", "pull.rebase", "false");
    const script = join(root, "upload-pack.sh");
    meanwhile(script, `${operation} side`, 'exec git-upload-pack "$@"');
    git(repo, "config", "remote.origin.uploadpack", script);
    await expect(pullCurrentBranch(repo)).rejects.toThrow();
    await expect(requireNoOpenGitOperation(repo)).rejects.toThrow(`a ${operation} is still open`);
  });

  it.each(["false", "true"])(
    "still cancels its own pull after another fetch, with pull.rebase %s",
    async (rebase) => {
      git(repo, "config", "pull.rebase", rebase);
      commit(repo, "remote.txt", "mine\n");
      const driver = meanwhile(join(root, "driver.sh"), "fetch -q origin main", "exit 1");
      git(repo, "config", "merge.fetching.driver", driver);
      writeFileSync(join(repo, ".git", "info", "attributes"), "remote.txt merge=fetching\n");
      const before = everything(repo);
      await expect(pullCurrentBranch(repo)).rejects.toThrow();
      expect(git(repo, "rev-parse", "FETCH_HEAD")).toBe(git(repo, "rev-parse", "origin/main"));
      expect(everything(repo)).toEqual(before);
    },
  );

  it("still cancels its own merge into base after a new commit on the branch", async () => {
    meanwhile(join(repo, ".git", "hooks", "post-checkout"), "commit --allow-empty -m new", "");
    const tip = git(repo, "rev-parse", "feature");
    await expect(mergeToBase(repo, { baseRef: "main" })).rejects.toThrow("Merge conflict");
    expect(git(repo, "rev-parse", "feature~1")).toBe(tip);
    await requireNoOpenGitOperation(mainWorktree);
    expect(git(mainWorktree, "status", "--porcelain")).toBe("");
  });
});
