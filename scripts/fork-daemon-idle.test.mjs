import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { busyReasons } from "./fork-daemon-idle.mjs";

function agent(overrides = {}) {
  return {
    id: "agent-0001-aaaa",
    title: "Fixer",
    status: "idle",
    pendingPermissions: [],
    ...overrides,
  };
}

const empty = { agents: [], workspaces: [], schedules: [] };

test("agents waiting for a person keep the daemon idle", () => {
  const state = {
    ...empty,
    agents: [
      agent({ status: "idle", requiresAttention: true, attentionReason: "finished" }),
      agent({ status: "error", requiresAttention: true, attentionReason: "error" }),
      agent({ status: "closed" }),
    ],
    workspaces: [
      { id: "w1", name: "main" },
      { id: "w2", runningSubagentCount: 0 },
    ],
    schedules: [{ id: "s1", runs: [{ status: "succeeded" }, { status: "failed" }] }],
  };
  assert.deepEqual(busyReasons(state), []);
});

test("a running or initializing agent is busy", () => {
  assert.deepEqual(busyReasons({ ...empty, agents: [agent({ status: "running" })] }), [
    "agent Fixer is running",
  ]);
  assert.deepEqual(
    busyReasons({ ...empty, agents: [agent({ status: "initializing", title: null })] }),
    ["agent agent-00 is initializing"],
  );
});

test("a pending permission is busy even when the agent is idle", () => {
  const state = { ...empty, agents: [agent({ pendingPermissions: [{ id: "p1" }] })] };
  assert.deepEqual(busyReasons(state), ["agent Fixer waits on 1 permission request(s)"]);
});

test("a queue that is not held on an idle agent is about to drain", () => {
  const queue = { held: false, count: 2 };
  assert.deepEqual(busyReasons({ ...empty, agents: [agent({ queue })] }), [
    "agent Fixer has 2 queued message(s) about to send",
  ]);
  // A held queue waits for a person; an errored agent's queue does not drain.
  assert.deepEqual(
    busyReasons({
      ...empty,
      agents: [agent({ queue: { held: true, count: 2 } }), agent({ queue, status: "error" })],
    }),
    [],
  );
});

test("a running provider subagent is busy while its parent is idle", () => {
  const state = {
    ...empty,
    agents: [agent({ status: "idle" })],
    workspaces: [{ id: "w1", name: "paseo", runningSubagentCount: 2 }],
  };
  assert.deepEqual(busyReasons(state), ["workspace paseo has 2 running subagent(s)"]);
});

const scriptPath = fileURLToPath(new URL("./fork-daemon-idle.mjs", import.meta.url));

const fakeClientSource = `
import { appendFileSync, readFileSync } from "node:fs";
const scenario = JSON.parse(readFileSync(process.env.FORK_IDLE_TEST_SCENARIO, "utf8"));
const record = (entry) =>
  appendFileSync(process.env.FORK_IDLE_TEST_REQUESTS, JSON.stringify(entry) + "\\n");
export function createHostClient() {
  return {
    async connect() {},
    async close() {},
    async fetchAgents() {
      record({ method: "fetchAgents" });
      return { entries: scenario.agents.map((agent) => ({ agent })), pageInfo: {} };
    },
    async fetchWorkspaces() {
      record({ method: "fetchWorkspaces" });
      return { entries: scenario.workspaces, pageInfo: {} };
    },
    getLastServerInfoMessage() {
      return { features: { agentMessageQueue: true } };
    },
    async listAgentQueue(id) {
      record({ method: "listAgentQueue", id });
      return { held: false, items: [] };
    },
    async scheduleList() {
      record({ method: "scheduleList" });
      return { schedules: scenario.schedules.map(({ id }) => ({ id })) };
    },
    async scheduleInspect({ id }) {
      record({ method: "scheduleInspect", id });
      return { schedule: scenario.schedules.find((schedule) => schedule.id === id) };
    },
  };
}
`;

async function withFakeDaemon(run) {
  const root = await mkdtemp(path.join(tmpdir(), "fork-daemon-idle-test-"));
  try {
    const modules = path.join(root, "modules");
    const clientDir = path.join(modules, "node_modules/@getpaseo/client");
    const serverDir = path.join(modules, "node_modules/@getpaseo/server");
    await mkdir(clientDir, { recursive: true });
    await mkdir(serverDir, { recursive: true });
    await Promise.all([
      writeFile(path.join(modules, "package.json"), "{}"),
      writeFile(
        path.join(clientDir, "package.json"),
        JSON.stringify({
          name: "@getpaseo/client",
          type: "module",
          exports: { "./node": "./node.js" },
        }),
      ),
      writeFile(path.join(clientDir, "node.js"), fakeClientSource),
      writeFile(
        path.join(serverDir, "package.json"),
        JSON.stringify({
          name: "@getpaseo/server",
          type: "module",
          exports: { "./daemon-control": "./daemon-control.js" },
        }),
      ),
      writeFile(
        path.join(serverDir, "daemon-control.js"),
        `export const resolvePaseoHome = () => ${JSON.stringify(root)};\n` +
          `export const waitForDaemonReady = async () => ({ listen: "127.0.0.1:0" });\n`,
      ),
    ]);
    const scenarioFile = path.join(root, "scenario.json");
    const requestFile = path.join(root, "requests.jsonl");
    return await run(async (scenario) => {
      await writeFile(scenarioFile, JSON.stringify(scenario));
      await writeFile(requestFile, "");
      const result = spawnSync(
        process.execPath,
        [scriptPath, "--modules", modules, "--home", root],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            FORK_IDLE_TEST_SCENARIO: scenarioFile,
            FORK_IDLE_TEST_REQUESTS: requestFile,
          },
        },
      );
      const requests = (await readFile(requestFile, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      return { ...result, requests };
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a busy agent stops before any queue or schedule request", async () => {
  await withFakeDaemon(async (run) => {
    const { status, stdout, requests } = await run({
      agents: [agent({ status: "running" })],
      workspaces: [],
      schedules: [{ id: "s1", runs: [{ status: "running" }] }],
    });
    assert.equal(status, 1);
    assert.equal(stdout, "agent Fixer is running\n");
    assert.deepEqual(
      requests.map(({ method }) => method),
      ["fetchAgents", "fetchWorkspaces"],
    );
  });
});

test("idle agents ask every queue and every schedule", async () => {
  await withFakeDaemon(async (run) => {
    const { status, stdout, requests } = await run({
      agents: [agent(), agent({ id: "agent-0002-bbbb", title: "Writer" })],
      workspaces: [],
      schedules: [
        { id: "s1", runs: [{ status: "succeeded" }] },
        { id: "s2", runs: [{ status: "succeeded" }] },
      ],
    });
    assert.equal(status, 0);
    assert.equal(stdout, "");
    assert.deepEqual(
      requests.filter(({ method }) => method === "listAgentQueue").map(({ id }) => id),
      ["agent-0001-aaaa", "agent-0002-bbbb"],
    );
    assert.equal(requests.filter(({ method }) => method === "scheduleList").length, 1);
    assert.deepEqual(
      requests.filter(({ method }) => method === "scheduleInspect").map(({ id }) => id),
      ["s1", "s2"],
    );
  });
});

test("schedule inspection stops after the first running schedule", async () => {
  await withFakeDaemon(async (run) => {
    const { status, stdout, requests } = await run({
      agents: [],
      workspaces: [],
      schedules: [
        { id: "s1", runs: [{ status: "succeeded" }] },
        { id: "s2", name: "nightly", runs: [{ status: "running" }] },
        { id: "s3", runs: [{ status: "succeeded" }] },
      ],
    });
    assert.equal(status, 1);
    assert.equal(stdout, "schedule nightly has a run in progress\n");
    assert.deepEqual(
      requests.filter(({ method }) => method === "scheduleInspect").map(({ id }) => id),
      ["s1", "s2"],
    );
  });
});

test("a schedule run in progress is busy", () => {
  const state = {
    ...empty,
    schedules: [
      { id: "s1", name: "nightly", runs: [{ status: "succeeded" }, { status: "running" }] },
    ],
  };
  assert.deepEqual(busyReasons(state), ["schedule nightly has a run in progress"]);
});
