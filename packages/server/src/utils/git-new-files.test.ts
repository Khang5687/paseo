import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createTempDirSync } from "../test-utils/temp-dir.js";
import { commitChanges, getCheckoutDiff, getCommitChanges } from "./checkout-git.js";
import { MAX_LISTED_NEW_FILES } from "./git-new-files.js";

let repo: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" });
}

function write(path: string, content = `${path}\n`): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

/** The files the last commit touched, each with its status letter. */
function lastCommit(): string[] {
  const fields = git("show", "--format=", "--name-status", "--no-renames", "-z", "HEAD")
    .split("\0")
    .filter(Boolean);
  const files: string[] = [];
  for (let index = 0; index < fields.length; index += 2) {
    files.push(`${fields[index]} ${fields[index + 1]}`);
  }
  return files.sort();
}

function newFiles(): string[] {
  return git("ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean).sort();
}

beforeEach(() => {
  repo = createTempDirSync("paseo-commit-new-files-");
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  write("src/known.txt");
  write("src/gone.txt");
  write(".gitignore", "ignored/\n");
  git("add", "-A");
  git("commit", "-m", "init");
});

describe("commitChanges with newFiles", () => {
  it("commits changed and deleted files and leaves every new file out", async () => {
    write("src/known.txt", "changed\n");
    rmSync(join(repo, "src/gone.txt"));
    write("left-by-another-chat.txt");

    await commitChanges(repo, { message: "mine", newFiles: [] });

    expect(lastCommit()).toEqual(["D src/gone.txt", "M src/known.txt"]);
    expect(newFiles()).toEqual(["left-by-another-chat.txt"]);
  });

  it("commits only the named new files, from a subdirectory too", async () => {
    write("src/known.txt", "changed\n");
    write("top.txt");
    write("src/new/picked.txt");
    write("src/new/not-picked.txt");

    await commitChanges(join(repo, "src"), {
      message: "picked",
      newFiles: ["src/new/picked.txt", "top.txt"],
    });

    expect(lastCommit()).toEqual(["A src/new/picked.txt", "A top.txt", "M src/known.txt"]);
    expect(newFiles()).toEqual(["src/new/not-picked.txt"]);
  });

  it.skipIf(process.platform === "win32")("takes every file name literally", async () => {
    const names = [
      "-A",
      "--all",
      ":(top)magic.txt",
      '"quoted".txt',
      "*.txt",
      "[ab].txt",
      "line\nbreak.txt",
      "with space.txt",
      "tệp.txt",
    ];
    for (const name of names) write(name);
    write("a.txt");
    write("other.txt");

    await commitChanges(repo, { message: "names", newFiles: names });

    expect(lastCommit()).toEqual(names.map((name) => `A ${name}`).sort());
    expect(newFiles()).toEqual(["a.txt", "other.txt"]);
  });

  it("commits nothing when a name is not a new file of this repository", async () => {
    write("src/known.txt", "changed\n");
    write("folder/inside.txt");
    write("ignored/secret.txt");
    const head = git("rev-parse", "HEAD");
    const refused = [
      "../outside.txt",
      join(repo, "folder/inside.txt"),
      "folder",
      "folder/",
      ".",
      "",
      "folder/../folder/inside.txt",
      "ignored/secret.txt",
      "src/known.txt",
      ".git/config",
      "missing.txt",
    ];

    for (const name of refused) {
      await expect(
        commitChanges(repo, { message: "no", newFiles: ["folder/inside.txt", name] }),
      ).rejects.toThrow("Nothing was committed");
    }

    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("diff", "--cached", "--name-only")).toBe("");
  });

  it("leaves out a file marked with intent-to-add unless it is picked", async () => {
    write("src/known.txt", "changed\n");
    rmSync(join(repo, "src/gone.txt"));
    // The same content as the deleted file, so Git calls it a rename.
    write("n [x].txt", "src/gone.txt\n");
    write("picked.txt");
    git("add", "--intent-to-add", "n [x].txt", "picked.txt");

    expect(await getCommitChanges(repo)).toEqual({
      changedFileCount: 2,
      newFolders: [{ path: "", fileCount: 2, files: ["n [x].txt", "picked.txt"] }],
    });
    const { structured } = await getCheckoutDiff(repo, {
      mode: "uncommitted",
      includeStructured: true,
      newFiles: ["picked.txt"],
    });
    expect(structured?.map((file) => file.path).sort()).toEqual([
      "picked.txt",
      "src/gone.txt",
      "src/known.txt",
    ]);

    await commitChanges(join(repo, "src"), { message: "picked", newFiles: ["picked.txt"] });

    expect(lastCommit()).toEqual(["A picked.txt", "D src/gone.txt", "M src/known.txt"]);
    expect(git("status", "--porcelain")).toBe(' A "n [x].txt"\n');
  });

  it("lists a nested repository marked with intent-to-add when the config hides submodules", async () => {
    write("src/known.txt", "changed\n");
    write("nested/file.txt");
    const nested = join(repo, "nested");
    git("init", "-q", nested);
    git("-C", nested, "add", ".");
    git("-C", nested, "-c", "user.name=T", "-c", "user.email=t@t", "commit", "-qm", "nested");
    git("add", "--intent-to-add", "nested");
    git("config", "diff.ignoreSubmodules", "all");

    expect((await getCommitChanges(repo)).newFolders).toEqual([
      { path: "", fileCount: 1, files: ["nested"] },
    ]);

    await commitChanges(repo, { message: "without nested", newFiles: [] });

    expect(lastCommit()).toEqual(["M src/known.txt"]);
  });

  // Only Linux file systems take a name that is not UTF-8.
  it.runIf(process.platform === "linux")(
    "commits nothing when it cannot leave out a file whose name is not UTF-8",
    async () => {
      write("src/known.txt", "changed\n");
      writeFileSync(Buffer.concat([Buffer.from(`${repo}/bad`), Buffer.from([0xff])]), "x");
      git("add", "--intent-to-add", ".");
      const before = git("rev-parse", "HEAD");

      await expect(commitChanges(repo, { message: "bad name", newFiles: [] })).rejects.toThrow(
        /Nothing was committed.*not valid UTF-8/,
      );

      expect(git("rev-parse", "HEAD")).toBe(before);
      expect(git("diff", "--cached", "--name-only")).toBe("");
    },
  );

  it("says why it cannot take a nested repository without a commit", async () => {
    const nested = join(repo, "nested");
    mkdirSync(nested);
    execFileSync("git", ["init", "-b", "main"], { cwd: nested });
    const head = git("rev-parse", "HEAD");

    await expect(commitChanges(repo, { message: "no", newFiles: ["nested/"] })).rejects.toThrow(
      "needs a commit first",
    );
    expect(git("rev-parse", "HEAD")).toBe(head);
  });

  it.skipIf(process.platform !== "linux")("refuses a name that is not UTF-8", async () => {
    writeFileSync(Buffer.concat([Buffer.from(`${repo}/bad`), Buffer.from([0xff])]), "bad\n");
    const [name] = (await getCommitChanges(repo)).newFolders[0].files;

    await expect(commitChanges(repo, { message: "no", newFiles: [name] })).rejects.toThrow(
      "is not valid UTF-8",
    );
    expect(git("diff", "--cached", "--name-only")).toBe("");
  });

  it("commits a new file somebody staged already", async () => {
    write("staged.txt");
    write("unstaged.txt");
    git("add", "staged.txt");

    await commitChanges(repo, { message: "staged", newFiles: [] });

    expect(lastCommit()).toEqual(["A staged.txt"]);
  });

  it("commits a nested repository as one entry", async () => {
    const nested = join(repo, "nested");
    mkdirSync(nested);
    execFileSync("git", ["init", "-b", "main"], { cwd: nested });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: nested });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: nested });
    execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: nested });
    execFileSync("git", ["commit", "--allow-empty", "-m", "nested"], { cwd: nested });
    expect((await getCommitChanges(repo)).newFolders).toEqual([
      { path: "nested", fileCount: 1, files: ["nested/"] },
    ]);

    await commitChanges(repo, { message: "nested", newFiles: ["nested/"] });

    expect(git("ls-files", "--stage", "nested")).toMatch(/^160000 /);
  });

  it("commits every new file for a caller that names none", async () => {
    write("a.txt");
    write("folder/b.txt");

    await commitChanges(repo, { message: "all" });

    expect(lastCommit()).toEqual(["A a.txt", "A folder/b.txt"]);
  });

  it("makes the first commit of a repository", async () => {
    git("update-ref", "-d", "HEAD");
    write("new.txt");

    expect(await getCommitChanges(repo)).toEqual({
      changedFileCount: 3,
      newFolders: [{ path: "", fileCount: 1, files: ["new.txt"] }],
    });
    await commitChanges(repo, { message: "first", newFiles: ["new.txt"] });

    expect(git("ls-files").trim().split("\n")).toContain("new.txt");
  });
});

describe("getCommitChanges", () => {
  it("counts known changes and groups new files by their outermost new folder", async () => {
    write("src/known.txt", "changed\n");
    git("mv", "src/gone.txt", "src/moved.txt");
    write("staged.txt");
    git("add", "staged.txt");
    write("root.txt");
    write("src/loose.txt");
    write("src/feature/a.txt");
    write("src/feature/deep/b.txt");
    write("ignored/secret.txt");

    expect(await getCommitChanges(join(repo, "src"))).toEqual({
      changedFileCount: 3,
      newFolders: [
        { path: "", fileCount: 1, files: ["root.txt"] },
        { path: "src", fileCount: 1, files: ["src/loose.txt"] },
        {
          path: "src/feature",
          fileCount: 2,
          files: ["src/feature/a.txt", "src/feature/deep/b.txt"],
        },
      ],
    });
  });

  it("counts a folder that is too large to list and still names the other files", async () => {
    for (let index = 0; index <= MAX_LISTED_NEW_FILES; index++) {
      write(`node_modules/pkg-${index % 50}/${index}.js`, "");
    }
    write("src/mine.txt");

    expect(await getCommitChanges(repo)).toEqual({
      changedFileCount: 0,
      newFolders: [
        { path: "node_modules", fileCount: MAX_LISTED_NEW_FILES + 1, files: [] },
        { path: "src", fileCount: 1, files: ["src/mine.txt"] },
      ],
    });
  });
});

describe("getCheckoutDiff with newFiles", () => {
  it("describes only what the commit takes", async () => {
    write("src/known.txt", "changed\n");
    write("picked.txt");
    write("not-picked.txt");
    const paths = async (picked?: string[]) =>
      (
        await getCheckoutDiff(repo, {
          mode: "uncommitted",
          includeStructured: true,
          newFiles: picked,
        })
      ).structured
        ?.map((file) => file.path)
        .sort();

    expect(await paths(["picked.txt"])).toEqual(["picked.txt", "src/known.txt"]);
    expect(await paths([])).toEqual(["src/known.txt"]);
    expect(await paths()).toEqual(["not-picked.txt", "picked.txt", "src/known.txt"]);
  });
});
