import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { readDaemonInstance, stopDaemonInstance } from "../src/server/daemon-instance.js";
import { resolveDaemonVersion } from "../src/server/daemon-version.js";
import { DaemonClient } from "../src/server/test-utils/daemon-client.js";
import { reapTerminalWorkers } from "../src/terminal/terminal-worker-reaper.js";
import {
  spawnIsolatedSupervisor,
  type IsolatedSupervisor,
} from "../src/test-utils/isolated-supervisor.js";
import { createTempDir, removeTempDir } from "../src/test-utils/temp-dir.js";

// One real daemon, started with three private keys, and one real child per way it starts a process.
// Every process of the tree reports the names it was started with (private-env-probe.cjs).
const PROBE = fileURLToPath(new URL("../src/test-utils/private-env-probe.cjs", import.meta.url));
const PRIVATE = ["ELEVENLABS_API_KEY", "MISTRAL_VIBE_API_KEY", "OPENROUTER_API_KEY"];
const LIST = "PASEO_PRIVATE_ENV";
const SHARED = "OPENAI_API_KEY";
const PROVIDERS = [
  "claude",
  "codex",
  "copilot",
  "opencode",
  "pi",
  "omp",
  "antigravity",
  "fx",
  "goose",
  "hermes",
  "hoplite",
  "muse",
  "mistral-vibe",
];

interface ProcessRecord {
  command: string;
  names: string[];
  overlay: boolean;
}

let home: string;
let work: string;
let supervisor: IsolatedSupervisor;
let client: DaemonClient;
let workspaceId: string;

const probe = (...args: string[]) => [process.execPath, PROBE, ...args];

const logOf = (daemonHome: string) => path.join(daemonHome, "processes.jsonl");

function startDaemon(daemonHome: string, ownEnv: Record<string, string>): IsolatedSupervisor {
  return spawnIsolatedSupervisor({
    home: daemonHome,
    ownEnv: {
      NODE_OPTIONS: `--require=${PROBE}`,
      PRIVATE_ENV_LOG: logOf(daemonHome),
      ELEVENLABS_API_KEY: "test-key-1",
      MISTRAL_VIBE_API_KEY: "test-key-2",
      OPENROUTER_API_KEY: "test-key-3",
      [SHARED]: "test-key-4",
      // Nothing listens there, so the usage check cannot reach OpenRouter.
      https_proxy: "http://127.0.0.1:1",
      ...ownEnv,
    },
  });
}

/** Connects once the daemon listens; `previousPid` is a daemon that is on its way out. */
async function connect(
  daemonHome: string,
  { diagnostics }: IsolatedSupervisor,
  previousPid?: number,
): Promise<DaemonClient> {
  return vi
    .waitFor(
      async () => {
        const instance = await readDaemonInstance(daemonHome);
        if (!instance?.listen) throw new Error("the daemon is not listening yet");
        const connected = new DaemonClient({
          url: `ws://${instance.listen}/ws`,
          reconnect: { enabled: false },
        });
        await connected.connect();
        if ((await connected.getDaemonStatus()).pid !== previousPid) return connected;
        await connected.close();
        throw new Error("the previous daemon still answers");
      },
      { timeout: 90_000, interval: 200 },
    )
    .catch((error: unknown) => {
      throw new Error(diagnostics(), { cause: error });
    });
}

async function stopDaemon(daemonHome: string, { process: child }: IsolatedSupervisor) {
  await stopDaemonInstance(daemonHome, { force: true, timeoutMs: 15_000 }).catch(() => undefined);
  child.kill("SIGKILL");
  await reapTerminalWorkers({ paseoHome: daemonHome, gracefulMs: 0 }).catch(() => undefined);
  await removeTempDir(daemonHome);
}

function records(daemonHome = home): ProcessRecord[] {
  const log = logOf(daemonHome);
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ProcessRecord);
}

/** Waits for a process whose command line contains `part`, then returns all of them. */
async function started(part: string): Promise<ProcessRecord[]> {
  const matching = () => records().filter((record) => record.command.includes(part));
  await expect
    .poll(() => matching().length, { timeout: 30_000, message: `no process ran ${part}` })
    .toBeGreaterThan(0);
  return matching();
}

async function expectClean(part: string): Promise<void> {
  for (const record of await started(part)) {
    // The key that is not on the list proves that the environment itself did arrive.
    expect(record).toEqual({ command: record.command, names: [SHARED], overlay: false });
  }
}

beforeAll(async () => {
  home = await createTempDir("paseo-private-env-", { cleanup: "manual" });
  work = path.join(home, "work");
  const bin = path.join(home, "bin");
  await mkdir(work);
  await mkdir(bin);
  const git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await writeFile(
    path.join(bin, "git"),
    `#!/bin/sh\n${probe("shim-git").join(" ")} </dev/null >/dev/null 2>&1\nexec ${git} "$@"\n`,
  );
  await chmod(path.join(bin, "git"), 0o755);
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  await writeFile(
    path.join(work, "paseo.json"),
    JSON.stringify({
      worktree: { setup: [probe("worktree-setup").join(" ")] },
      scripts: { probe: { type: "script", command: probe("workspace-script").join(" ") } },
    }),
  );
  execFileSync("git", ["-C", work, "add", "-A"]);
  const author = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
  execFileSync("git", ["-C", work, ...author, "commit", "-qm", "start"]);
  await writeFile(
    path.join(home, "config.json"),
    JSON.stringify({
      version: 1,
      pluginsEnabled: true,
      features: { voiceMode: { stt: { provider: "mistral" }, tts: { provider: "elevenlabs" } } },
      agents: {
        providers: {
          ...Object.fromEntries(PROVIDERS.map((id) => [id, { enabled: true, command: probe(id) }])),
          scheduled: { extends: "acp", label: "Scheduled", command: probe("schedule") },
          overlaid: {
            extends: "acp",
            label: "Overlaid",
            command: probe("overlaid"),
            env: { OPENROUTER_API_KEY: "test-overlay" },
          },
        },
      },
    }),
  );
  supervisor = startDaemon(home, {
    PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
    [LIST]: [...PRIVATE, "MISSPELLED_KEY", "sk-test-pasted"].join(","),
  });
  client = await connect(home, supervisor);
  const opened = await client.openProject(work);
  if (!opened.workspace) throw new Error(opened.error ?? "the project did not open");
  workspaceId = opened.workspace.id;
}, 120_000);

afterAll(async () => {
  await client?.close();
  await stopDaemon(home, supervisor);
}, 60_000);

test("the supervisor and the daemon start with the keys, then drop them from their environment", async () => {
  for (const part of ["supervisor-entrypoint", "daemon-worker"]) {
    const [first] = await started(part);
    expect(first?.names).toEqual([...PRIVATE, LIST, SHARED]);
  }
  supervisor.process.kill("SIGUSR2");
  process.kill((await client.getDaemonStatus()).pid, "SIGUSR2");
  await expect
    .poll(() => records().filter(({ command }) => command.startsWith("now ")).length)
    .toBe(2);
  await expectClean("now ");
});

test("speech and the OpenRouter usage card still find their keys", async () => {
  const { config } = await client.getDaemonConfig();
  expect(config.features?.voiceMode.tts).toMatchObject({
    provider: "elevenlabs",
    hasApiKey: true,
    route: "direct",
  });
  expect(config.features?.voiceMode.stt).toMatchObject({ provider: "mistral", hasApiKey: true });
  const { reports } = await client.listUsageReports();
  // The card had a key to ask with: what failed is the closed proxy.
  expect(reports.find((report) => report.id === "openrouter-host:key")?.report).toEqual({
    status: "error",
    error: "fetch failed",
  });
}, 60_000);

test("a listed name that is not set is in the log, and nothing that may be a value", async () => {
  const daemonLog = readFileSync(path.join(home, "daemon.log"), "utf8");
  expect(daemonLog).toContain('"names":["MISSPELLED_KEY"],"unreadableEntries":1');
  expect(daemonLog).not.toContain("sk-test-pasted");
});

test("a terminal, its worker and a Run card's command", async () => {
  const [command, ...args] = probe("terminal");
  const created = await client.createTerminal(work, "probe", undefined, {
    workspaceId,
    command,
    args,
  });
  expect(created.error).toBeNull();
  await expectClean("terminal");
  await expectClean("--launch");
});

test("a workspace script and a worktree setup command", async () => {
  expect((await client.startWorkspaceScript(workspaceId, "probe")).error).toBeNull();
  await expectClean("workspace-script");
  // Without an agent: the probe is no real one, and a daemon that cannot start the agent takes the
  // worktree away again, setup and all.
  const worktree = await client.createPaseoWorktree({
    cwd: work,
    worktreeSlug: "probe",
    action: "branch-off",
    refName: "main",
  });
  expect(worktree.error).toBeNull();
  await expectClean("worktree-setup");
}, 60_000);

test.each(PROVIDERS)(
  "a %s agent and its checks",
  async (provider) => {
    await client.getProviderDiagnostic(provider).catch(() => undefined);
    await client.createAgent({ provider, cwd: work, workspaceId }).catch(() => undefined);
    await expectClean(`${PROBE} ${provider}`);
  },
  60_000,
);

test("an MCP server that Paseo starts for an agent", async () => {
  const [command, ...args] = probe("mcp-server");
  await client
    .createAgent({
      provider: "omp",
      cwd: work,
      workspaceId,
      mcpServers: { probe: { type: "stdio", command: command!, args } },
    })
    .catch(() => undefined);
  await expectClean("mcp-server");
}, 60_000);

test("an agent that a schedule starts", async () => {
  const { schedule, error } = await client.scheduleCreate({
    prompt: "probe",
    cadence: { type: "cron", expression: "0 9 1 1 *" },
    target: { type: "new-agent", config: { provider: "scheduled", cwd: work } },
  });
  if (!schedule) throw new Error(error ?? "the schedule was not created");
  const before = records().length;
  await client.scheduleRunOnce({ id: schedule.id }).catch(() => undefined);
  await expect
    .poll(
      () =>
        records()
          .slice(before)
          .some((record) => record.command.endsWith("schedule")),
      {
        timeout: 30_000,
      },
    )
    .toBe(true);
  await expectClean(`${PROBE} schedule`);
}, 60_000);

test("a plugin's process, the process it starts, and the plugin compiler", async () => {
  const directory = path.join(home, "probe-plugin");
  await mkdir(directory);
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({
      id: "probe-plugin",
      requirements: { paseo: `>=${resolveDaemonVersion(import.meta.url)}` },
    }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    `import { spawnProcess } from "@getpaseo/plugin/server";
     export default function contribute() {
       spawnProcess(${JSON.stringify(process.execPath)}, ${JSON.stringify([PROBE, "plugin-child"])});
       return () => {};
     }`,
  );
  await client.installDirectoryPlugin(directory);
  await expectClean("plugin-process");
  await expectClean("plugin-child");
  await expectClean("compiler-worker");
}, 60_000);

test("git", async () => {
  await expectClean("shim-git");
});

test("a key set for one provider still reaches that provider", async () => {
  await client.createAgent({ provider: "overlaid", cwd: work, workspaceId }).catch(() => undefined);
  for (const record of await started(`${PROBE} overlaid`)) {
    expect(record).toMatchObject({ names: ["OPENROUTER_API_KEY", SHARED], overlay: true });
  }
}, 60_000);

// Last, so that it covers whatever the daemon started above, named here or not.
test("no process below the daemon was started with a private key", () => {
  const leaked = records()
    .filter(({ command }) => !/^[^ ]*(supervisor-entrypoint|daemon-worker)\.ts/.test(command))
    .filter(({ names, overlay }) => !overlay && names.some((name) => name !== SHARED));
  // tsx starts a loader thread in the supervisor and one in the daemon, before any Paseo code runs.
  expect(leaked.map(({ command }) => command)).toEqual(["thread ", "thread "]);
});

test("a terminal worker from before the list starts clean terminals", async () => {
  const oldHome = await createTempDir("paseo-private-env-old-", { cleanup: "manual" });
  const folder = path.join(oldHome, "work");
  await mkdir(folder);
  const openTerminal = async (daemon: DaemonClient, args: string[]) => {
    const { workspace } = await daemon.openProject(folder);
    const terminal = { workspaceId: workspace!.id, command: process.execPath, args };
    expect((await daemon.createTerminal(folder, "probe", undefined, terminal)).error).toBeNull();
  };
  const namesOf = async (name: string) => {
    const find = () => records(oldHome).find(({ command }) => command.endsWith(` ${name}`));
    await expect.poll(find, { timeout: 30_000 }).toBeDefined();
    return find()?.names;
  };
  const workers = () =>
    records(oldHome).filter(({ command }) => command.includes("--paseo-terminal-worker")).length;

  let running = startDaemon(oldHome, {});
  try {
    const before = await connect(oldHome, running);
    // A terminal that stays open keeps its worker through the restart.
    await openTerminal(before, ["-e", "setInterval(() => {}, 1000)"]);
    await openTerminal(before, [PROBE, "before-list"]);
    expect(await namesOf("before-list")).toEqual([...PRIVATE, SHARED]);
    const { pid } = await before.getDaemonStatus();
    running.process.kill("SIGKILL");
    process.kill(pid, "SIGKILL");
    await before.close().catch(() => undefined);

    running = startDaemon(oldHome, {
      [LIST]: PRIVATE.join(","),
      PASEO_VOICE_STT_PROVIDER: "mistral",
    });
    const after = await connect(oldHome, running, pid);
    await openTerminal(after, [PROBE, "after-list"]);
    expect(await namesOf("after-list")).toEqual([SHARED]);
    expect(workers()).toBe(1);

    // The supervisor hands the keys and the list to every daemon it starts.
    const { pid: listedPid } = await after.getDaemonStatus();
    await after.restartServer("test");
    await after.close().catch(() => undefined);
    const restarted = await connect(oldHome, running, listedPid);
    await openTerminal(restarted, [PROBE, "after-restart"]);
    expect(await namesOf("after-restart")).toEqual([SHARED]);
    const { config } = await restarted.getDaemonConfig();
    expect(config.features?.voiceMode.stt).toMatchObject({ provider: "mistral", hasApiKey: true });
    await restarted.close();
  } finally {
    await stopDaemon(oldHome, running);
  }
}, 180_000);
