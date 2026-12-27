import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitMutationService } from "../server/session/git-mutation/git-mutation-service.js";
import { createNoopWorkspaceGitService } from "../server/test-utils/workspace-git-service-stub.js";
import { createTempDirSync, removeTempDirSync } from "../test-utils/temp-dir.js";
import {
  mergeFromBase,
  mergeToBase,
  pullCurrentBranch,
  requireStashKeepsIgnoredFiles,
} from "./checkout-git.js";

// Every action that lets git write files, against a file of the user that git ignores.

const IGNORED = ".env\nlocal/\nbuild\n";
const MINE = "the only copy\n";

let root: string;
/** The checkout git writes in. */
let target: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString();

function write(cwd: string, file: string, text: string): void {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
}

function commit(cwd: string, file: string, text: string): void {
  write(cwd, file, text);
  git(cwd, "add", "-f", file);
  git(cwd, "commit", "-qm", `add ${file}`);
}

const noGit = createNoopWorkspaceGitService();
const branches = createGitMutationService({
  workspaceGitService: {
    ...noGit,
    getGitSnapshot: async (cwd) => {
      const snapshot = await noGit.getGitSnapshot(cwd);
      return { ...snapshot, git: { ...snapshot.git, isGit: true, isDirty: false } };
    },
    validateBranchRef: async (_cwd, name) =>
      name === "new" ? { kind: "remote-only", name, remoteRef: "side" } : { kind: "local", name },
    hasLocalBranch: async () => false,
  },
  logger: pino({ level: "silent" }),
});

interface Action {
  /** The branch checked out in `target`, and the one that brings the files in. */
  into: string;
  from: string;
  run: () => Promise<unknown>;
}

const other = () => join(root, "other");
const pull = () => pullCurrentBranch(target);
const ACTIONS: Record<string, Action> = {
  "merge into base": {
    into: "main",
    from: "feature",
    run: () => mergeToBase(other(), { baseRef: "main" }),
  },
  "squash into base": {
    into: "main",
    from: "feature",
    run: () => mergeToBase(other(), { baseRef: "main", mode: "squash" }),
  },
  "update from base": {
    into: "feature",
    from: "main",
    run: () => mergeFromBase(target, { baseRef: "main" }),
  },
  pull: { into: "feature", from: "remote", run: pull },
  "pull that rebases": {
    into: "feature",
    from: "remote",
    run: () => {
      git(target, "config", "pull.rebase", "true");
      return pull();
    },
  },
  "switch branch": {
    into: "feature",
    from: "side",
    run: () => {
      // Git does not switch to a branch that another worktree has open.
      git(other(), "checkout", "-q", "--detach");
      return branches.checkoutExistingBranch(target, "side");
    },
  },
  "switch to a branch of the remote": {
    into: "feature",
    from: "side",
    run: () => branches.checkoutExistingBranch(target, "new"),
  },
  "new branch": {
    into: "feature",
    from: "side",
    run: () =>
      branches.createBranchFromBase({ cwd: target, baseBranch: "side", newBranchName: "new" }),
  },
};

/** `target` on `into`, and a second worktree on `from`, where files are committed. */
function open({ into, from }: Action): void {
  target = join(root, "target");
  git(root, "init", "-q", "-b", "main", "target");
  git(target, "config", "user.email", "test@test.com");
  git(target, "config", "user.name", "Test");
  git(target, "config", "commit.gpgsign", "false");
  git(target, "config", "gc.auto", "0");
  write(target, "tracked/a.txt", "one\ntwo\nthree\n");
  commit(target, "tracked/a.txt", "one\ntwo\nthree\n");
  commit(target, ".gitignore", IGNORED);
  if (into !== "main") git(target, "checkout", "-qb", into);
  git(target, "worktree", "add", "-q", ...(from === "main" ? [] : ["-b", from]), other(), "main");
  if (from === "remote") {
    git(target, "config", "branch.feature.remote", ".");
    git(target, "config", "branch.feature.merge", "refs/heads/remote");
  }
}

beforeEach(() => {
  root = createTempDirSync("ignored-files-", { cleanup: "manual" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  removeTempDirSync(root);
});

const state = () => ({
  head: git(target, "rev-parse", "--symbolic-full-name", "HEAD", "HEAD^{commit}"),
  commit: git(target, "rev-parse", "HEAD"),
  status: git(target, "status", "--porcelain"),
});

describe.each(Object.entries(ACTIONS))("rule: %s never overwrites an ignored file", (_, action) => {
  const isSwitch = action.from === "side";

  /** What the other side commits, and where his own ignored file sits. */
  it.each([
    ["the same path", ".env", ".env"],
    ["a file in an ignored folder", "local/keys/a.json", "local/keys/a.json"],
    ["a file where his folder is", "build", "build/cache/data.db"],
    ["a folder where his file is", ".env/production", ".env"],
    ['a name with "conflict" in it', "local/conflict *.txt", "local/conflict *.txt"],
  ])("%s", async (_name, theirs, mine) => {
    for (const hasOwnCommits of [false, true]) {
      if (hasOwnCommits) commit(target, "own.txt", "own\n");
      else {
        open(action);
        commit(other(), theirs, "theirs\n");
        write(target, mine, MINE);
      }
      const before = state();
      const error = await action.run().catch((reason: unknown) => reason);
      expect(readFileSync(join(target, mine), "utf8")).toBe(MINE);
      expect(String(error)).toContain(isSwitch ? theirs.split("/")[0] : mine);
      if (!isSwitch) expect(String(error)).toContain("Nothing was changed: this would overwrite");
      expect(state()).toEqual(before);
    }
  });

  it("and goes on when his ignored files are not in the way", async () => {
    open(action);
    commit(other(), "local/theirs.json", "theirs\n");
    write(target, "local/mine.json", MINE);
    write(target, ".env", MINE);
    commit(target, "own.txt", "own\n");
    await action.run();
    expect(readFileSync(join(target, "local/theirs.json"), "utf8")).toBe("theirs\n");
    expect(readFileSync(join(target, "local/mine.json"), "utf8")).toBe(MINE);
    expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
  });
});

const MERGES = Object.entries(ACTIONS).filter(([, { from }]) => from !== "side");
// A rebase starts from their files, so it writes also what our own commits took out.
const REAL_MERGES = MERGES.filter(([name]) => name !== "pull that rebases");

it.each(REAL_MERGES)(
  "%s goes on when we took the file out and they left it as it was",
  async (name, action) => {
    open(action);
    commit(target, ".env", "in git once\n");
    git(other(), "merge", "-q", action.into);
    git(target, "rm", "-q", "--cached", ".env");
    git(target, "commit", "-qm", "take .env out");
    write(target, ".env", MINE);
    commit(other(), "theirs.txt", "theirs\n");
    await action.run();
    expect(readFileSync(join(target, "theirs.txt"), "utf8")).toBe("theirs\n");
    expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
    // They change it: git would write their version next to a conflict.
    commit(target, "own.txt", "own\n");
    commit(other(), ".env", "changed\n");
    await expect(action.run(), name).rejects.toThrow("overwrite .env in");
    expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
  },
);

it.each(MERGES)("%s sees our file that follows a folder they renamed", async (_name, action) => {
  open(action);
  commit(target, "tracked/data.db", "ours\n");
  commit(other(), "tracked/b.txt", "four\nfive\nsix\n");
  git(other(), "mv", "tracked", "local");
  git(other(), "commit", "-qm", "rename");
  write(target, "local/data.db", MINE);
  await expect(action.run()).rejects.toThrow("overwrite local/data.db in");
  expect(readFileSync(join(target, "local/data.db"), "utf8")).toBe(MINE);
});

it.each(MERGES)("%s sees the file when a merge driver of his own prints", async (_name, action) => {
  open(action);
  commit(target, "both.txt", "one\ntwo\nthree\nfour\nfive\n");
  git(other(), "merge", "-q", action.into);
  commit(target, "both.txt", "ours\ntwo\nthree\nfour\nfive\n");
  commit(other(), "both.txt", "one\ntwo\nthree\nfour\ntheirs\n");
  git(
    target,
    "config",
    "merge.mine.driver",
    "git rev-parse HEAD; printf 'solved %P'; git merge-file %A %O %B",
  );
  writeFileSync(join(root, "attributes"), "both.txt merge=mine\n");
  git(target, "config", "core.attributesFile", join(root, "attributes"));
  commit(other(), ".env", "theirs\n");
  write(target, ".env", MINE);
  await expect(action.run()).rejects.toThrow("overwrite .env in");
  removeTempDirSync(join(target, ".env"));
  await action.run();
  expect(readFileSync(join(target, "both.txt"), "utf8")).toBe("ours\ntwo\nthree\nfour\ntheirs\n");
});

it.each([
  ["only this branch had", false],
  ["they still have", true],
])("a pull that rebases sees a file that our commit took out and %s", async (_name, isShared) => {
  const action = ACTIONS["pull that rebases"]!;
  open(action);
  commit(target, ".env", "in git once\n");
  if (isShared) git(other(), "merge", "-q", "feature");
  commit(other(), "theirs.txt", "theirs\n");
  git(target, "rm", "-q", "--cached", ".env");
  git(target, "commit", "-qm", "take .env out");
  write(target, ".env", MINE);
  await expect(action.run()).rejects.toThrow("overwrite .env in");
  expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
});

it("merges into a base in the same checkout only when neither step overwrites his file", async () => {
  open(ACTIONS["update from base"]!);
  commit(other(), ".env", "theirs\n");
  git(target, "worktree", "remove", other());
  write(target, ".env", MINE);
  const before = state();
  await expect(mergeToBase(target, { baseRef: "main" })).rejects.toThrow(".env");
  expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
  expect(state()).toEqual(before);
});

it("a pull that rebases reads its commits whatever he set for git log", async () => {
  const action = ACTIONS["pull that rebases"]!;
  open(action);
  git(target, "config", "log.showSignature", "true");
  git(target, "config", "log.diffMerges", "first-parent");
  git(target, "config", "diff.renames", "copies");
  commit(target, ".env", "in git once\n");
  git(target, "rm", "-q", "--cached", ".env");
  git(target, "commit", "-qm", "take .env out");
  commit(other(), "theirs.txt", "theirs\n");
  write(target, ".env", MINE);
  await expect(action.run()).rejects.toThrow("overwrite .env in");
});

it("a pull that rebases sees a file that one of its commits makes ignored", async () => {
  const action = ACTIONS["pull that rebases"]!;
  open(action);
  commit(target, "secret.txt", "in git once\n");
  git(target, "rm", "-q", "--cached", "secret.txt");
  git(target, "commit", "-qm", "take secret.txt out");
  write(target, "secret.txt", MINE);
  commit(other(), ".gitignore", `${IGNORED}secret.txt\n`);
  await expect(action.run()).rejects.toThrow("overwrite secret.txt in");
  expect(readFileSync(join(target, "secret.txt"), "utf8")).toBe(MINE);
});

it("a pull that rebases goes on with nothing new, unless it takes a merge apart", async () => {
  const action = ACTIONS["pull that rebases"]!;
  open(action);
  git(target, "checkout", "-qb", "topic");
  commit(target, ".env", "in git once\n");
  git(target, "rm", "-q", "--cached", ".env");
  git(target, "commit", "-qm", "take .env out");
  git(target, "checkout", "-q", "feature");
  git(target, "merge", "-q", "--ff-only", "topic");
  write(target, ".env", MINE);
  await action.run();
  expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
  git(target, "update-ref", "refs/heads/feature", git(target, "rev-parse", "remote").trim());
  git(target, "reset", "-q");
  git(target, "merge", "-q", "--no-ff", "--no-edit", "topic");
  await expect(action.run()).rejects.toThrow("overwrite .env in");
  expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
});

it("a pull that rebases sees that the remote dropped a commit, with nothing new", async () => {
  const action = ACTIONS["pull that rebases"]!;
  open(action);
  commit(other(), "dropped.txt", "dropped later\n");
  git(target, "merge", "-q", "--ff-only", "remote");
  commit(target, ".env", "in git once\n");
  git(target, "rm", "-q", "--cached", ".env");
  git(target, "commit", "-qm", "take .env out");
  write(target, ".env", MINE);
  git(other(), "reset", "-q", "--hard", "HEAD~1");
  await expect(action.run()).rejects.toThrow("overwrite .env in");
  expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
});

it.each(["feat/a=b", "a.b=c"])("pulls on the branch %s", async (branch) => {
  open(ACTIONS.pull!);
  git(target, "branch", "-m", branch);
  commit(other(), "theirs.txt", "theirs\n");
  await pull();
  expect(readFileSync(join(target, "theirs.txt"), "utf8")).toBe("theirs\n");
  commit(other(), ".env", "theirs\n");
  write(target, ".env", MINE);
  await expect(pull()).rejects.toThrow("overwrite .env in");
});

describe("rule: a stash that comes back never overwrites an ignored file", () => {
  const check = () => requireStashKeepsIgnoredFiles(target, "stash@{0}");
  const CASES: Record<string, () => string> = {
    "it added": () => {
      write(target, ".env", "stashed\n");
      git(target, "add", "-f", ".env");
      git(target, "stash", "push", "-q");
      return ".env";
    },
    "it changed, taken out of git since": () => {
      commit(target, ".env", "in git once\n");
      write(target, ".env", "stashed\n");
      git(target, "stash", "push", "-q");
      git(target, "rm", "-q", ".env");
      git(target, "commit", "-qm", "take .env out");
      return ".env";
    },
    "that follows a folder renamed since": () => {
      write(target, "tracked/data.db", "stashed\n");
      git(target, "add", "-f", "tracked/data.db");
      git(target, "stash", "push", "-q");
      git(target, "mv", "tracked", "local");
      git(target, "commit", "-qm", "rename");
      return "local/data.db";
    },
  };

  it("and comes back from another branch, whose own files it does not bring", async () => {
    open(ACTIONS.pull!);
    git(target, "checkout", "-qb", "topic");
    commit(target, ".env", "in git on topic\n");
    write(target, "tracked/a.txt", "stashed\n");
    git(target, "stash", "push", "-q");
    git(target, "checkout", "-q", "feature");
    write(target, ".env", MINE);
    await check();
  });

  it.each(Object.entries(CASES))("%s", async (_name, stash) => {
    open(ACTIONS.pull!);
    const file = stash();
    await check();
    write(target, file, MINE);
    await expect(check()).rejects.toThrow(`overwrite ${file} in`);
  });
});

it("names three files and counts the rest", async () => {
  open(ACTIONS["update from base"]!);
  for (const file of ["a", "b", "c", "d", "e"]) {
    commit(other(), `local/${file}`, "theirs\n");
    write(target, `local/${file}`, MINE);
  }
  await expect(mergeFromBase(target, { baseRef: "main" })).rejects.toThrow(
    `Nothing was changed: this would overwrite local/a, local/b, local/c and 2 more in ${target}, and git has no copy of what is there. Move or rename it, then try again.`,
  );
});

describe.skipIf(process.platform === "win32")("with another git", () => {
  /** Runs `script` before each git command; `exec` in it replaces the command. */
  function wrapGit(script: string): void {
    const realGit = execFileSync("sh", ["-c", "command -v git"]).toString().trim();
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin", "git"), `#!/bin/sh\n${script}\nexec '${realGit}' "$@"\n`, {
      mode: 0o755,
    });
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
  }

  // Git has no such flag for a merge of two histories: there the check right before it is all.
  it.each(MERGES)(
    "%s keeps a file that appears right before git starts a fast-forward",
    async (_name, action) => {
      open(action);
      commit(other(), ".env", "theirs\n");
      wrapGit(`case " $* " in *" merge "*|*" pull "*) printf '${MINE}' > '${target}/.env' ;; esac`);
      await expect(action.run()).rejects.toThrow(".env");
      expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
    },
  );

  it("a stash keeps the file when git is older than 2.40", async () => {
    open(ACTIONS.pull!);
    commit(target, ".env", "in git once\n");
    write(target, ".env", "stashed\n");
    git(target, "stash", "push", "-q");
    git(target, "rm", "-q", ".env");
    git(target, "commit", "-qm", "take .env out");
    write(target, ".env", MINE);
    wrapGit(`[ "$1" = merge-tree ] && echo 'error: unknown option' >&2 && exit 129`);
    await expect(requireStashKeepsIgnoredFiles(target, "stash@{0}")).rejects.toThrow(
      "overwrite .env in",
    );
  });

  it.each(MERGES)("%s keeps the file when git is older than 2.38", async (_name, action) => {
    open(action);
    commit(other(), ".env", "theirs\n");
    commit(target, "own.txt", "own\n");
    write(target, ".env", MINE);
    wrapGit(`[ "$1" = merge-tree ] && echo 'fatal: unknown rev --write-tree' >&2 && exit 128`);
    await expect(action.run()).rejects.toThrow("overwrite .env in");
    expect(readFileSync(join(target, ".env"), "utf8")).toBe(MINE);
  });
});

it("a pull keeps the merge options he set for the branch", async () => {
  open(ACTIONS.pull!);
  git(target, "config", "branch.feature.mergeOptions", "--no-ff");
  commit(other(), "theirs.txt", "theirs\n");
  await pull();
  expect(git(target, "log", "-1", "--format=%p").trim().split(" ")).toHaveLength(2);
});
