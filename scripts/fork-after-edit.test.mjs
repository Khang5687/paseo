import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

const scripts = import.meta.dirname;
const GB = 1024 ** 3;

/** Says what it does in $CHECKS, and is not done while $HOLD exists. */
const FAKE_CHECK = `
import { appendFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
appendFileSync(process.env.CHECKS + ".priority", "check " + os.getPriority() + "\\n");
const name = path.basename(process.cwd());
const log = (line) => appendFileSync(process.env.CHECKS, line + "\\n");
process.on("SIGTERM", () => {
  log("stopped " + name);
  process.exit(1);
});
log(["start", name, ...process.argv.slice(2)].join(" "));
while (existsSync(process.env.HOLD)) await new Promise((resolve) => setTimeout(resolve, 10));
log("end " + name);
`;
const FAKE_LINT = `
import { appendFileSync } from "node:fs";
import os from "node:os";
appendFileSync(process.env.CHECKS + ".priority", "lint " + os.getPriority() + "\\n");
appendFileSync(process.env.CHECKS + ".lint", process.argv.slice(2).join(" ") + "\\n");
`;

async function until(what, isTrue) {
  for (let i = 0; !isTrue(); i++) {
    assert.ok(i < 1000, `${what} did not happen`);
    await sleep(20);
  }
}

/** A home with enough memory, and checkouts whose type check is FAKE_CHECK. */
function createMachine(t) {
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fork-after-edit-")));
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    writeFileSync(path.join(home, file), content);
  };
  const hold = path.join(home, "hold");
  const checks = path.join(home, "checks");
  const running = [];
  t.after(async () => {
    release();
    await Promise.all(running);
    rmSync(home, { recursive: true, force: true });
  });
  const release = () => rmSync(hold, { force: true });
  const setMemory = ({ free = 8 * GB, high = 20 * GB, max = "max", used = 10 * GB }) => {
    write("meminfo", `MemTotal: 32000000 kB\nMemAvailable:   ${Math.floor(free / 1024)} kB\n`);
    write("slice/memory.high", `${high}\n`);
    write("slice/memory.max", `${max}\n`);
    write("slice/memory.current", `${used}\n`);
  };
  setMemory({});
  const env = {
    ...process.env,
    HOME: home,
    HEAVY_HELD: "1",
    HEAVY_MEMINFO: path.join(home, "meminfo"),
    AGENT_ROOM_CG: path.join(home, "slice"),
    CHECKS: checks,
    HOLD: hold,
  };
  delete env.GITHUB_ACTIONS;
  const createCheckout = (name) => {
    const root = path.join(home, name);
    write(`${name}/package.json`, JSON.stringify({ workspaces: [] }));
    write(`${name}/.gitignore`, ".dev/\nnode_modules/\n");
    write(`${name}/node_modules/.package-lock.json`, "{}");
    write(`${name}/scripts/fork-typecheck.mjs`, FAKE_CHECK);
    write(`${name}/scripts/fork-lint.mjs`, FAKE_LINT);
    write(`${name}/src/a.ts`, "export const a = 0;\n");
    write(`${name}/src/same.ts`, "export const same = 0;\n");
    spawnSync("git", ["init", "-q"], { cwd: root });
    spawnSync("git", ["add", "."], { cwd: root });
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const commit = spawnSync("git", [...identity, "commit", "-qm", "all"], { cwd: root });
    assert.equal(commit.status, 0, String(commit.stderr));
    /** What the extension does after an edit; resolves when the process ends. */
    const edit = async () => {
      write(`${name}/src/a.ts`, `export const a = ${Math.random()};\n`);
      const worker = spawn(process.execPath, [path.join(scripts, "fork-after-edit.mjs")], {
        cwd: root,
        env,
        stdio: ["ignore", "ignore", "inherit"],
      });
      running.push(once(worker, "exit"));
      await until("the end of the process", () => worker.exitCode !== null);
      assert.equal(worker.exitCode, 0);
    };
    return { root, edit };
  };
  const log = () => (existsSync(checks) ? readFileSync(checks, "utf8").trim().split("\n") : []);
  return {
    home,
    write,
    env,
    log,
    linted: () => readFileSync(`${checks}.lint`, "utf8").trim(),
    priorities: () => readFileSync(`${checks}.priority`, "utf8").trim().split("\n").sort(),
    lock: path.join(home, ".paseo-fork-build/after-edit.lock"),
    holdChecks: () => write("hold", ""),
    release,
    setMemory,
    createCheckout,
  };
}

test("an edit starts a type check that stays small, and lints what changed", async (t) => {
  const { write, log, linted, priorities, lock, createCheckout } = createMachine(t);
  const { edit } = createCheckout("one");
  write("one/src/new.ts", "export const added = 0;\n");
  await edit();
  assert.deepEqual(log(), ["start one --light", "end one"]);
  assert.equal(linted(), "src/a.ts src/new.ts");
  assert.deepEqual(priorities(), ["check 19", "lint 19"], "the lowest there is");
  assert.equal(existsSync(lock), false);
});

test("nothing starts with less than 6 GB, on the machine or for all agents together", async (t) => {
  const { log, setMemory, createCheckout } = createMachine(t);
  const { edit } = createCheckout("one");
  for (const memory of [
    { free: 5.9 * GB },
    { high: 20 * GB, used: 14.1 * GB },
    { high: "max", max: 20 * GB, used: 14.1 * GB },
  ]) {
    setMemory(memory);
    await edit();
    assert.deepEqual(log(), [], JSON.stringify(memory));
  }
  setMemory({ free: 6 * GB, used: 14 * GB });
  await edit();
  assert.equal(log().length, 2, "6 GB is enough");
  setMemory({ high: "max", used: 30 * GB });
  await edit();
  assert.equal(log().length, 4, "no limit for the agents");
});

test("nothing starts while the memory guard has paused the big jobs", async (t) => {
  const { write, log, createCheckout } = createMachine(t);
  const { edit } = createCheckout("one");
  write("slice/agent-heavy.slice/cgroup.freeze", "1\n");
  await edit();
  assert.deepEqual(log(), []);
  write("slice/agent-heavy.slice/cgroup.freeze", "0\n");
  await edit();
  assert.equal(log().length, 2);
});

test("the off file turns it off", async (t) => {
  const { write, log, createCheckout } = createMachine(t);
  write(".paseo-fork-build/after-edit-off", "");
  await createCheckout("one").edit();
  assert.deepEqual(log(), []);
});

test("an edit in the middle of a check starts it again, in the same process", async (t) => {
  const { log, holdChecks, release, createCheckout } = createMachine(t);
  const { edit } = createCheckout("one");
  holdChecks();
  const worker = edit();
  await until("the first check", () => log().length === 1);
  await edit();
  await until("the second check", () => log().length === 3);
  release();
  await worker;
  assert.deepEqual(log(), ["start one --light", "stopped one", "start one --light", "end one"]);
});

test("a check does not start again when the memory went away meanwhile", async (t) => {
  const { log, lock, holdChecks, setMemory, createCheckout } = createMachine(t);
  const { edit } = createCheckout("one");
  holdChecks();
  const worker = edit();
  await until("the first check", () => log().length === 1);
  setMemory({ free: 5 * GB });
  await edit();
  await worker;
  assert.deepEqual(log(), ["start one --light", "stopped one"]);
  assert.equal(existsSync(lock), false);
});

test("one checkout is checked at a time on the whole machine", async (t) => {
  const { log, holdChecks, release, createCheckout } = createMachine(t);
  const one = createCheckout("one");
  const two = createCheckout("two");
  holdChecks();
  const worker = one.edit();
  await until("the first check", () => log().length === 1);
  await two.edit();
  assert.deepEqual(log(), ["start one --light"]);
  release();
  await worker;
  await two.edit();
  assert.deepEqual(log().slice(1), ["end one", "start two --light", "end two"]);
});

test("a lock whose process is gone does not stop the next check", async (t) => {
  const { write, log, createCheckout } = createMachine(t);
  const { root, edit } = createCheckout("one");
  // This process lives, and is no check after an edit.
  write(".paseo-fork-build/after-edit.lock", `${process.pid} ${root}`);
  await edit();
  assert.equal(log().length, 2);
});

/** `npm run typecheck`, as an agent runs it. */
async function ownCheck(root, env) {
  const script = path.join(scripts, "fork-typecheck.mjs");
  const [code] = await once(spawn(process.execPath, [script], { cwd: root, env }), "exit");
  assert.equal(code, 0);
}

test("no check starts after an edit that the agent checks at once", async (t) => {
  const { env, log, lock, createCheckout } = createMachine(t);
  const { root, edit } = createCheckout("one");
  const worker = edit();
  await until("the lock", () => existsSync(lock));
  // The last edit stays a moment ago, however slow this machine is.
  const later = new Date(Date.now() + 60_000);
  utimesSync(path.join(root, ".dev/after-edit"), later, later);
  await ownCheck(root, env);
  await worker;
  assert.deepEqual(log(), []);
  assert.equal(existsSync(lock), false);
});

test("the agent's own type check ends the one after an edit, in its checkout only", async (t) => {
  const { env, log, lock, holdChecks, createCheckout } = createMachine(t);
  const one = createCheckout("one");
  const two = createCheckout("two");
  holdChecks();
  const worker = one.edit();
  await until("the check after the edit", () => log().length === 1);
  await ownCheck(two.root, env);
  await sleep(200);
  assert.deepEqual(log(), ["start one --light"]);
  await ownCheck(one.root, env);
  await worker;
  assert.deepEqual(log(), ["start one --light", "stopped one"]);
  assert.equal(existsSync(lock), false);
});

test("Oh My Pi starts it in each checkout that an edit or a write names", async (t) => {
  const { home, write } = createMachine(t);
  const started = path.join(home, "started");
  write("bin/node", `#!/bin/sh\necho "$(basename "$PWD") $(basename "$1")" >> "${started}"\n`);
  spawnSync("chmod", ["+x", path.join(home, "bin/node")]);
  for (const name of ["one", "two", "three"]) {
    write(`${name}/.git`, "gitdir: elsewhere\n");
    write(`${name}/packages/protocol/package.json`, "{}");
  }
  write("other-repo/.git", "gitdir: elsewhere\n");
  const { PATH } = process.env;
  process.env.PATH = `${path.join(home, "bin")}${path.delimiter}${PATH}`;
  t.after(() => (process.env.PATH = PATH));

  const { default: afterEdit } = await import("../.omp/extensions/after-edit.ts");
  let onResult;
  afterEdit({ on: (event, handler) => event === "tool_result" && (onResult = handler) });
  const names = () => (existsSync(started) ? readFileSync(started, "utf8") : "").split("\n").sort();
  /** The checkouts it started in after one tool call. */
  const after = async (toolName, input, count) => {
    rmSync(started, { force: true });
    onResult({ toolName, input }, { cwd: path.join(home, "one") });
    await until(`${count} starts`, () => names().length > count);
    // One more would come now.
    await sleep(100);
    return names()
      .filter(Boolean)
      .map((line) => line.replace(" fork-after-edit.mjs", ""));
  };

  const patch = [
    "@@:open packages/app/src/a.ts",
    "@@:find",
    `import "${home}/three/src/c.ts";`,
    "@@:rep",
    `@@:open ${home}/two/src/b.tsx`,
    `@@:open ${home}/two/src/c.tsx`,
  ].join("\n");
  assert.deepEqual(await after("edit", { input: patch }, 2), ["one", "two"]);
  const content = `import "${home}/three/src/c.ts";`;
  assert.deepEqual(await after("write", { path: `${home}/two/x.json`, content }, 1), ["two"]);
  assert.deepEqual(await after("write", { path: "README.md", content }, 0), []);
  assert.deepEqual(await after("write", { path: `${home}/other-repo/a.ts`, content }, 0), []);
  assert.deepEqual(await after("read", { path: `${home}/two/x.ts` }, 0), []);
});
