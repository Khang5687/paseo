import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDirSync(root);
});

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

describe("rule: a squash into base that does not finish leaves the base as it was", () => {
  const squash = () => mergeToBase(repo, { baseRef: "main", mode: "squash" });
  const write = (file: string, text: string) => writeFileSync(join(mainWorktree, file), text);
  const read = (file: string) => readFileSync(join(mainWorktree, file), "utf8");
  const STAGED = "Nothing was changed: files are staged in";

  beforeEach(() => {
    commit(repo, "new.txt", "from the branch\n");
    commit(mainWorktree, "mine.txt", "committed\n");
  });

  it.each(["false", "true"])(
    "with changes of his own in other files, with merge.autostash %s",
    async (autostash) => {
      git(repo, "config", "merge.autostash", autostash);
      write("mine.txt", "changed\n");
      write("untracked.txt", "mine\n");
      const before = everything(mainWorktree);
      await expect(squash()).rejects.toThrow("Merge conflict");
      expect(everything(mainWorktree)).toEqual(before);
      expect(read("mine.txt")).toBe("changed\n");
    },
  );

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
      await expect(squash()).rejects.toThrow(STAGED);
      expect(everything(mainWorktree)).toEqual(before);
    }
  });

  it.each(["has commits of its own", "is behind the branch", "is behind, with a file in the way"])(
    "with a staged file of his own, when the base %s",
    async (base) => {
      if (base !== "has commits of its own") {
        git(mainWorktree, "reset", "-q", "--hard", "feature~1");
      }
      if (base === "is behind, with a file in the way") {
        commit(repo, "merge-conflict.txt", "from the branch\n");
        write("merge-conflict.txt", "mine\n");
      }
      write("work.txt", "mine\n");
      git(mainWorktree, "add", "work.txt");
      const before = everything(mainWorktree);
      await expect(squash()).rejects.toThrow(STAGED);
      expect(everything(mainWorktree)).toEqual(before);
      expect(read("work.txt")).toBe("mine\n");
    },
  );

  describe.skipIf(process.platform === "win32")("while someone else works there", () => {
    const hook = (name: string, script: string) =>
      writeFileSync(join(repo, ".git", "hooks", name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

    it("who stages a file during the checkout", async () => {
      git(mainWorktree, "reset", "-q", "--hard", "feature~1");
      commit(repo, "merge-conflict.txt", "from the branch\n");
      write("merge-conflict.txt", "mine\n");
      write("work.txt", "mine\n");
      hook("post-checkout", "git add work.txt");
      await expect(squash()).rejects.toThrow(STAGED);
      expect(git(mainWorktree, "status", "--porcelain")).toBe(
        "A  work.txt\n?? merge-conflict.txt\n",
      );
      expect(read("work.txt")).toBe("mine\n");
    });

    it("who stages a file right before git starts", async () => {
      git(mainWorktree, "reset", "-q", "--hard", "feature~1");
      commit(repo, "merge-conflict.txt", "from the branch\n");
      write("merge-conflict.txt", "mine\n");
      write("work.txt", "mine\n");
      const realGit = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
      mkdirSync(join(root, "bin"));
      writeFileSync(
        join(root, "bin", "git"),
        `#!/bin/sh\ncase "$*" in *--squash*) '${realGit}' add work.txt ;; esac\nexec '${realGit}' "$@"\n`,
        { mode: 0o755 },
      );
      vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
      await expect(squash()).rejects.toThrow();
      expect(git(mainWorktree, "status", "--porcelain")).toBe(
        "A  work.txt\n?? merge-conflict.txt\n",
      );
      expect(read("work.txt")).toBe("mine\n");
    });

    it("who stashes in another worktree before his own changes are back", async () => {
      git(repo, "config", "merge.autostash", "true");
      write("mine.txt", "changed\n");
      writeFileSync(join(repo, "new.txt"), "theirs\n");
      const { status } = everything(mainWorktree);
      hook(
        "reference-transaction",
        `[ "$1" = committed ] && grep -q refs/stash && mkdir '${join(root, "once")}' 2>/dev/null || exit 0
(unset $(git rev-parse --local-env-vars); git -C '${repo}' stash push -qm theirs) >/dev/null 2>&1`,
      );
      await expect(squash()).rejects.toThrow("Merge conflict");
      expect(everything(mainWorktree).status).toBe(status);
      expect(read("mine.txt")).toBe("changed\n");
      expect(git(repo, "stash", "list", "-1")).toContain("theirs");
    });
  });
});

const MERGES = Object.entries(ACTIONS).filter(([name]) => /into base|update from base/.test(name));

describe.each(MERGES)("%s that git does not finish", (name, action) => {
  /** Both sides have commits of their own, with nothing in conflict. */
  beforeEach(() => {
    git(mainWorktree, "reset", "-q", "--hard", "feature~1");
    commit(mainWorktree, "main.txt", "from main\n");
    commit(mainWorktree, "both.txt", "from main\n");
    commit(repo, "feature.txt", "from the branch\n");
  });

  const isSquash = name === "squash into base";
  const fail = () => action.run().then(String, String);

  it.skipIf(process.platform === "win32").each([
    ["says no", ""],
    ["says CONFLICT (content)", "echo 'CONFLICT (content): in my hook' >&2"],
    ["changes the files of the merge", 'echo changed >> "$FILE"'],
    ["stages all it finds", "git add -A"],
    ["stages what is in git", "git add -u"],
    ["takes a file out of git", 'git rm -q --cached "$FILE"'],
    ["makes and stages a file", "echo new > made.txt; git add made.txt"],
  ])("rule: no file and no edit of his is gone after a hook that %s", async (_does, script) => {
    const cwd = action.checkout();
    // "Update from base" wants a clean checkout, so there he works while the hook runs.
    const work = "echo mine > untracked.txt; echo edited > remote.txt; echo mine > staged.txt";
    const startsClean = name === "update from base";
    commit(cwd, "remote.txt", "in git\n");
    if (!startsClean) {
      execFileSync("sh", ["-c", "echo mine > untracked.txt; echo edited > remote.txt"], { cwd });
    }
    for (const hook of ["pre-commit", "pre-merge-commit"]) {
      writeFileSync(
        join(repo, ".git", "hooks", hook),
        `#!/bin/sh
FILE=${cwd === repo ? "main.txt" : "feature.txt"}
${work}
git add staged.txt
${script}
echo 'not on my watch' >&2
exit 1
`,
        { mode: 0o755 },
      );
    }
    const text = await fail();
    expect(text).toContain("Git refused the commit: ");
    expect(text).toContain("not on my watch");
    expect(text).toContain(
      `${isSquash ? "The changes are staged" : "The merge is still open"} in ${cwd}, on ${cwd === repo ? "feature" : "main"}. Commit there, or undo the merge.`,
    );
    expect(text).not.toContain("Merge conflict");
    expect(readFileSync(join(cwd, "untracked.txt"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(cwd, "remote.txt"), "utf8")).toBe("edited\n");
    expect(readFileSync(join(cwd, "staged.txt"), "utf8")).toBe("mine\n");
    // Nothing of it is lost with a second try either.
    const before = everything(cwd);
    expect(await fail()).toMatch(/Nothing was changed: |uncommitted changes/);
    expect(everything(cwd)).toEqual(before);
  });

  it.skipIf(process.platform === "win32").each([
    // Our time limit ends git the same way.
    ["kills git", "kill -9 $PPID; sleep 0.2", /^Error: Git did not finish the commit: \S/],
    ["says nothing", "exit 1", /^Error: Git refused the commit: \S/],
  ])("tells where the changes are when the hook %s", async (_hook, script, expected) => {
    const cwd = action.checkout();
    const isAutostash = name !== "update from base";
    commit(cwd, "remote.txt", "in git\n");
    if (isAutostash) {
      git(cwd, "config", "merge.autostash", "true");
      writeFileSync(join(cwd, "remote.txt"), "edited\n");
    }
    for (const hook of ["pre-commit", "pre-merge-commit"]) {
      writeFileSync(join(repo, ".git", "hooks", hook), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    }
    const text = await fail();
    expect(text).toMatch(expected);
    expect(text).toContain(`in ${cwd}, on ${cwd === repo ? "feature" : "main"}. Commit there`);
    expect(text.includes("Your own changes are put aside")).toBe(isAutostash);
    if (!isAutostash) return;
    for (const hook of ["pre-commit", "pre-merge-commit"]) {
      rmSync(join(repo, ".git", "hooks", hook));
    }
    git(cwd, "commit", "-qm", "his own");
    expect(readFileSync(join(cwd, "remote.txt"), "utf8")).toBe("edited\n");
  });

  it.skipIf(process.platform === "win32" || name === "squash into base")(
    "says that the merge is done when only the hook after it is killed",
    async () => {
      const cwd = action.checkout();
      const hook = join(repo, ".git", "hooks", "post-merge");
      writeFileSync(hook, "#!/bin/sh\nkill -9 $PPID; sleep 0.2\n", { mode: 0o755 });
      const before = git(cwd, "rev-parse", "HEAD");
      const text = await fail();
      expect(git(cwd, "rev-parse", "HEAD^")).toBe(before);
      expect(text).toMatch(/^Error: The merge is done, but a hook after it did not finish: \S/);
      expect(text).toContain(`open in ${cwd}. Run "git merge --quit" there.`);
      git(cwd, "merge", "--quit");
      expect(git(cwd, "status", "--porcelain")).toBe("");
    },
  );

  it.skipIf(process.platform === "win32" || name !== "squash into base")(
    "says where the changes are when the hook takes them out of the index",
    async () => {
      const cwd = action.checkout();
      commit(cwd, "remote.txt", "in git\n");
      git(cwd, "config", "merge.autostash", "true");
      writeFileSync(join(cwd, "remote.txt"), "edited\n");
      const hook = join(repo, ".git", "hooks", "pre-commit");
      writeFileSync(hook, "#!/bin/sh\ngit restore --staged .\nexit 1\n", { mode: 0o755 });
      const text = await fail();
      expect(text).toContain(`The changes are in ${cwd}, not staged, on main. Commit there`);
      expect(text).toContain("Your own changes are put aside");
    },
  );

  it.skipIf(process.platform === "win32" || name !== "squash into base")(
    "does not send him to commit again when only the hook after the commit is killed",
    async () => {
      const cwd = action.checkout();
      commit(cwd, "remote.txt", "in git\n");
      git(cwd, "config", "merge.autostash", "true");
      writeFileSync(join(cwd, "remote.txt"), "edited\n");
      const hook = join(repo, ".git", "hooks", "post-commit");
      writeFileSync(hook, "#!/bin/sh\nkill -9 $PPID; sleep 0.2\n", { mode: 0o755 });
      const before = git(cwd, "rev-parse", "HEAD");
      const text = await fail();
      expect(git(cwd, "rev-parse", "HEAD^")).toBe(before);
      expect(text).toMatch(/^Error: A hook did not finish: \S/);
      expect(text).toContain(`Run "git merge --quit" in ${cwd}`);
      expect(text).not.toContain("Commit there");
      git(cwd, "merge", "--quit");
      git(cwd, "stash", "pop");
      expect(readFileSync(join(cwd, "remote.txt"), "utf8")).toBe("edited\n");
    },
  );

  it("says so when signing fails", async () => {
    git(repo, "config", "commit.gpgsign", "true");
    git(repo, "config", "gpg.program", join(root, "no-such-program"));
    const text = await fail();
    expect(text).toContain("Git refused the commit: ");
    expect(text).toContain("no-such-program");
    expect(text).toContain("Commit there, or undo the merge.");
  });

  it("a file with CONFLICT in its name that is in the way is no merge conflict", async () => {
    const cwd = action.checkout();
    commit(cwd === repo ? mainWorktree : repo, "CONFLICT (a).txt", "theirs\n");
    writeFileSync(join(cwd, "CONFLICT (a).txt"), "mine\n");
    git(repo, "config", "status.showUntrackedFiles", "no");
    const before = everything(cwd);
    const text = await fail();
    expect(text).toContain("would be overwritten by merge");
    expect(text).toContain("CONFLICT (a).txt");
    expect(text).not.toMatch(/Merge conflict|refused the commit/);
    expect(everything(cwd)).toEqual(before);
    expect(readFileSync(join(cwd, "CONFLICT (a).txt"), "utf8")).toBe("mine\n");
  });

  it("a real conflict is still named as one, however git shows it", async () => {
    const cwd = action.checkout();
    commit(repo, "both.txt", "from the branch\n");
    const before = everything(cwd);
    git(repo, "config", "pull.twohead", "resolve");
    expect(await fail()).toContain("Merge conflict");
    expect(everything(cwd)).toEqual(before);
    git(repo, "config", "--unset", "pull.twohead");
    git(repo, "config", "rerere.enabled", "true");
    git(repo, "config", "rerere.autoupdate", "true");
    stop(cwd, ["merge", cwd === repo ? "main" : "feature"]);
    writeFileSync(join(cwd, "both.txt"), "solved\n");
    git(cwd, "add", "both.txt");
    git(cwd, "commit", "-qm", "solved");
    git(cwd, "reset", "-q", "--hard", "HEAD~1");
    expect(await fail()).toContain("Merge conflict");
    expect(everything(cwd)).toEqual(before);
  });
});

it.skipIf(process.platform === "win32").each(["merge", "squash"] as const)(
  "rule: a refused %s stays where it is when the base is in the same folder",
  async (mode) => {
    git(mainWorktree, "reset", "-q", "--hard", "feature~1");
    commit(mainWorktree, "main.txt", "from main\n");
    git(repo, "worktree", "remove", "--force", mainWorktree);
    writeFileSync(join(repo, "untracked.txt"), "mine\n");
    for (const hook of ["pre-commit", "pre-merge-commit"]) {
      const script = "#!/bin/sh\ngit add -A\necho 'not on my watch' >&2\nexit 1\n";
      writeFileSync(join(repo, ".git", "hooks", hook), script, { mode: 0o755 });
    }
    await expect(mergeToBase(repo, { baseRef: "main", mode })).rejects.toThrow(
      `in ${repo}, on main. Commit there, or undo the merge.`,
    );
    expect(everything(repo).open).toEqual(mode === "merge" ? ["MERGE_HEAD"] : []);
    expect(git(repo, "diff", "--cached", "--name-only")).toContain("file.txt");
    expect(readFileSync(join(repo, "untracked.txt"), "utf8")).toBe("mine\n");
  },
);

it("a squash with nothing to commit says so", async () => {
  git(mainWorktree, "reset", "-q", "--hard", "feature~1");
  await mergeToBase(repo, { baseRef: "main", mode: "squash" });
  await expect(mergeToBase(repo, { baseRef: "main", mode: "squash" })).rejects.toThrow(
    "nothing to commit",
  );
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
