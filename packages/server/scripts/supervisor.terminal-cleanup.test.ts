import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { array, assert as assertProperty, asyncProperty, constant, constantFrom } from "fast-check";
import { describe, expect, test } from "vitest";

// A real supervisor with scripted workers. Each worker generation logs what it sees to an
// events file; `cleanupTerminals` logs "cleanup". The order of events is the contract: a kill
// intent cleans up before the next worker starts, a keep intent, a crash or a daemon that never
// was ready never cleans up.

async function runSupervisorWith(
  workerScript: string,
  timeoutMs = 8_000,
  { onWorkerReady = "undefined" } = {},
) {
  const home = await mkdtemp(path.join(tmpdir(), "paseo-terminal-cleanup-"));
  const workerPath = path.join(home, "worker.mjs");
  const runnerPath = path.join(home, "runner.mjs");
  const eventsPath = path.join(home, "events.jsonl");
  const supervisor = new URL("./supervisor.ts", import.meta.url).href;
  await writeFile(
    workerPath,
    `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
    const counter = ${JSON.stringify(path.join(home, "generation"))};
    const generation = existsSync(counter) ? Number(readFileSync(counter, "utf8")) + 1 : 1;
    writeFileSync(counter, String(generation));
    const record = (event) =>
      appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify(event) + "\\n");
    record({ started: generation });
    ${workerScript}
  `,
  );
  await writeFile(
    runnerPath,
    `
    import { appendFileSync } from "node:fs";
    import { runSupervisor } from ${JSON.stringify(supervisor)};
    runSupervisor({
      name: "TerminalCleanupTest", startupMessage: "starting", restartOnCrash: true,
      resolveWorkerEntry: () => ${JSON.stringify(workerPath)}, workerArgs: [], workerExecArgv: [],
      onWorkerReady: ${onWorkerReady},
      cleanupTerminals: async () => {
        appendFileSync(${JSON.stringify(eventsPath)}, JSON.stringify("cleanup") + "\\n");
      },
    });
  `,
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("PASEO_")),
  );
  const child = spawn(process.execPath, ["--import", "tsx", runnerPath], {
    cwd: fileURLToPath(new URL("../../../", import.meta.url)),
    env: { ...env, HOME: home, PASEO_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(output));
      }, timeoutMs);
      child.once("error", reject);
      child.once("close", (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    const events = (await readFile(eventsPath, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as unknown);
    return { code, output, events };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

// Generation 1 asks for `firstIntent`; generation 2 (if any) stops with `secondIntent`.
function scriptedWorker(firstIntent: string, secondIntent = "") {
  return `
    process.on("message", (message) => {
      if (message.type !== "paseo:graceful-shutdown") return;
      record({ graceful: generation, keepTerminals: message.keepTerminals });
      process.exit(0);
    });
    process.send({ type: "paseo:ready", listen: "endpoint-" + generation, serverId: "srv" });
    if (generation === 1) { ${firstIntent} }
    else { ${secondIntent} }
  `;
}

const stopKeeping = `process.send({ type: "paseo:shutdown", reason: "test", keepTerminals: true });`;

const oneRestart = constantFrom("crashes", "restarts and keeps", "restarts and closes");
// One crash at most: a second one soon after makes the supervisor give up.
const maybeRestarts = array(oneRestart, { maxLength: 2 }).filter(
  (ends) => ends.filter((end) => end === "crashes").length < 2,
);
/** How the last daemon ends, the first three before it was ready, and what came before it. */
const lastEnds = [
  ["fails to start", maybeRestarts],
  ["is stopped too early", constant([])],
  ["is stopped too early", maybeRestarts.filter((ends) => ends.length > 0)],
  ["stops and keeps", maybeRestarts],
  ["stops and closes", maybeRestarts],
] as const;

/** The worker of a run whose daemons end as `ends` says, one after the other. */
function workerEnding(ends: readonly string[]) {
  return `
    const end = ${JSON.stringify(ends)}[generation - 1];
    process.on("message", (message) => {
      if (message.type === "paseo:graceful-shutdown") process.exit(0);
    });
    const ask = (type, keepTerminals) => process.send({ type, reason: "test", keepTerminals });
    if (end === "fails to start") process.exit(1);
    if (end === "is stopped too early") process.kill(process.ppid, "SIGTERM");
    else process.send({ type: "paseo:ready", listen: "e" + generation, serverId: "srv" }, () => {
      if (end === "crashes") process.exit(1);
      if (end === "restarts and keeps") ask("paseo:restart", true);
      if (end === "restarts and closes") ask("paseo:restart", false);
      if (end === "stops and keeps") ask("paseo:shutdown", true);
      if (end === "stops and closes") ask("paseo:shutdown", false);
    });
  `;
}

test("rule: open terminals close only when a daemon that ran is told to close them", async () => {
  // Each run starts real processes, so every end gets its own run and none is left to chance.
  for (const [last, before] of lastEnds) {
    const run = asyncProperty(before, async (restarts) => {
      const ends = [...restarts, last];
      const result = await runSupervisorWith(workerEnding(ends), 20_000);
      const told = ends.filter((end) => end.endsWith("and closes")).length;
      const ranBefore = restarts.length > 0;
      const stoppedEarly = last === "is stopped too early" && ranBefore ? 1 : 0;
      const closed = result.events.filter((event) => event === "cleanup").length;
      expect(closed, result.output).toBe(told + stoppedEarly);
      expect(result.events.filter((event) => event !== "cleanup")).toHaveLength(ends.length);
    });
    const numRuns = last === "is stopped too early" ? 1 : 2;
    await assertProperty(run, { numRuns, interruptAfterTimeLimit: 12_000 });
  }
}, 90_000);

describe("supervisor terminal cleanup", () => {
  test("a keep restart passes keepTerminals and never cleans up", async () => {
    const result = await runSupervisorWith(
      scriptedWorker(
        `process.send({ type: "paseo:restart", reason: "test", keepTerminals: true });`,
        stopKeeping,
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { graceful: 1, keepTerminals: true },
      { started: 2 },
      { graceful: 2, keepTerminals: true },
    ]);
  });

  test("a kill restart cleans up after the worker exits and before the respawn", async () => {
    const result = await runSupervisorWith(
      scriptedWorker(
        `process.send({ type: "paseo:restart", reason: "test", keepTerminals: false });`,
        stopKeeping,
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { graceful: 1, keepTerminals: false },
      "cleanup",
      { started: 2 },
      { graceful: 2, keepTerminals: true },
    ]);
  });

  test("a kill restart whose worker hangs cleans up after the forced kill, before the respawn", async () => {
    const result = await runSupervisorWith(
      `
      process.on("message", (message) => {
        if (message.type !== "paseo:graceful-shutdown") return;
        record({ graceful: generation, keepTerminals: message.keepTerminals });
        if (generation === 2) process.exit(0);
      });
      process.send({ type: "paseo:ready", listen: "endpoint-" + generation, serverId: "srv" });
      if (generation === 1) {
        process.send({ type: "paseo:restart", reason: "test", keepTerminals: false });
        setInterval(() => {}, 1000);
      } else {
        ${stopKeeping}
      }
    `,
      20_000,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { graceful: 1, keepTerminals: false },
      "cleanup",
      { started: 2 },
      { graceful: 2, keepTerminals: true },
    ]);
  }, 30_000);

  test("a crash restart keeps terminals", async () => {
    const result = await runSupervisorWith(scriptedWorker(`process.exit(1);`, stopKeeping));
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { started: 2 },
      { graceful: 2, keepTerminals: true },
    ]);
  });

  test("a daemon that fails before it is ready keeps terminals", async () => {
    const result = await runSupervisorWith(`process.exit(1);`);
    expect(result.code, result.output).toBe(1);
    expect(result.events).toEqual([{ started: 1 }]);
  });

  test("a crash whose replacement never gets ready keeps terminals", async () => {
    const result = await runSupervisorWith(`
      if (generation === 2) process.exit(1);
      process.send({ type: "paseo:ready", listen: "endpoint", serverId: "srv" }, () => process.exit(1));
    `);
    expect(result.code, result.output).toBe(1);
    expect(result.events).toEqual([{ started: 1 }, { started: 2 }]);
  });

  test("a daemon that cannot publish its endpoint keeps terminals", async () => {
    const result = await runSupervisorWith(scriptedWorker(""), undefined, {
      onWorkerReady: `async () => { throw new Error("disk full"); }`,
    });
    expect(result.code, result.output).toBe(1);
    expect(result.events).toEqual([{ started: 1 }, { graceful: 1, keepTerminals: true }]);
  });

  test("a daemon that is stopped before it was ready keeps terminals", async () => {
    const result = await runSupervisorWith(`
      process.on("message", (message) => {
        if (message.type !== "paseo:graceful-shutdown") return;
        record({ graceful: generation, keepTerminals: message.keepTerminals });
        process.exit(0);
      });
      process.kill(process.ppid, "SIGTERM");
    `);
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([{ started: 1 }, { graceful: 1, keepTerminals: true }]);
  });

  test("SIGTERM to a daemon that was ready cleans up", async () => {
    const result = await runSupervisorWith(scriptedWorker(""), undefined, {
      onWorkerReady: `async () => { process.kill(process.pid, "SIGTERM"); }`,
    });
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { graceful: 1, keepTerminals: false },
      "cleanup",
    ]);
  });

  test("a kill stop cleans up when the supervisor exits", async () => {
    const result = await runSupervisorWith(
      scriptedWorker(
        `process.send({ type: "paseo:shutdown", reason: "test", keepTerminals: false });`,
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.events).toEqual([
      { started: 1 },
      { graceful: 1, keepTerminals: false },
      "cleanup",
    ]);
  });
});
