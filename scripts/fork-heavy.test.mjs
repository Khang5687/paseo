import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { heavy } from "./fork-heavy.mjs";

const canLock = spawnSync("sh", ["-c", "command -v flock"]).status === 0;

/** A folder of programs that stand in for the real ones, first on the PATH of what runs in `env`. */
function standIns(dir) {
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const add = (name, text) =>
    writeFileSync(path.join(bin, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
  // One at a time, and straight on inside a turn, as the real one.
  add(
    "heavy",
    `[[ \${HEAVY_HELD:-} == 1 ]] && exec "$@"
     exec 9>>"${dir}/lock"; flock 9; HEAVY_HELD=1 exec "$@"`,
  );
  const big = `echo "start \${HEAVY_HELD:-0} $PWD $*" >>"${dir}/log"; sleep 0.2; echo end >>"${dir}/log"`;
  add("npm", `[[ $1 == --version ]] && { echo 10.0.0; exit; }\n${big}`);
  add("npx", big);
  add("systemctl", "exit 0");
  add("ssh", `shift; exec env HOME="${dir}/home" bash -c "$1"`);
  mkdirSync(path.join(dir, "home"));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CI: "", GITHUB_ACTIONS: "" };
  delete env.HEAVY_HELD;
  // A login shell may set the PATH anew.
  writeFileSync(path.join(dir, "home/.bash_profile"), `export PATH="${env.PATH}"\n`);
  return env;
}

/** A small repo with the real scripts, its origin beside it. */
function scratchRepo(dir, env) {
  const repo = path.join(dir, "checkout");
  cpSync(import.meta.dirname, path.join(repo, "scripts"), { recursive: true });
  mkdirSync(path.join(repo, "packages/app"), { recursive: true });
  mkdirSync(path.join(repo, "packages/cli/bin"), { recursive: true });
  writeFileSync(path.join(repo, "packages/app/package.json"), "{}");
  writeFileSync(path.join(repo, "packages/cli/bin/paseo"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(path.join(repo, "package.json"), "{}");
  writeFileSync(path.join(repo, "package-lock.json"), '{ "packages": {} }');
  writeFileSync(path.join(repo, ".gitignore"), "node_modules\n");
  // npm ci makes it, and the stamp goes in there.
  const git = (...args) => execFileSync("git", args, { cwd: repo, env, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "one");
  git("clone", "-q", "--bare", repo, path.join(dir, "origin.git"));
  git("remote", "add", "origin", path.join(dir, "origin.git"));
  return repo;
}

const finished = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (text) => (output += text));
    child.stderr.on("data", (text) => (output += text));
    child.on("close", (status) => resolve({ status, output }));
  });

test("a GitHub machine runs a big step as it is", () => {
  const env = { ...process.env, GITHUB_ACTIONS: "true" };
  assert.deepEqual(heavy("npm", ["ci"], env), ["npm", ["ci"]]);
});

test(
  "the big steps of a build wait for each other",
  { skip: !canLock, timeout: 120_000 },
  async (t) => {
    const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fork-heavy-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const env = standIns(dir);
    const repo = scratchRepo(dir, env);
    const other = path.join(dir, "other");
    execFileSync("git", ["clone", "-q", path.join(dir, "origin.git"), other], { env });
    for (const folder of [repo, other]) mkdirSync(path.join(folder, "node_modules"));
    const prepare = ["scripts/fork-prepare.mjs"];
    const results = await Promise.all([
      finished("node", prepare, { cwd: repo, env }),
      // The whole APK's script has its turn already and prepares the same checkout.
      finished("heavy", ["node", ...prepare], { cwd: repo, env }),
      finished("node", prepare, { cwd: other, env }),
      finished("bash", ["scripts/fork-remote-daemon.sh", "host", "build"], { cwd: repo, env }),
    ]);
    for (const { status, output } of results.slice(0, 3)) assert.equal(status, 0, output);
    const buildLogs = path.join(dir, "home/paseo-fork/releases");
    assert.ok(existsSync(buildLogs), results[3].output);

    const lines = readFileSync(path.join(dir, "log"), "utf8").trim().split("\n");
    lines.forEach((line, index) => {
      assert.match(
        line,
        index % 2 === 0 ? /^start 1 / : /^end$/,
        `two at once:\n${lines.join("\n")}`,
      );
    });
    const installs = lines.filter((line) => / ci /.test(line));
    assert.ok(
      installs.some((line) => line.includes("/releases/")),
      lines.join("\n"),
    );
    assert.ok(installs.length >= 3, lines.join("\n"));
    assert.ok(
      lines.some((line) => line.includes("run build:daemon-web-ui")),
      `${lines.join("\n")}\n${results[3].output}`,
    );
  },
);
