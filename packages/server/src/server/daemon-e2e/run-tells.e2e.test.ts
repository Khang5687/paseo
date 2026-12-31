import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { formatRunName } from "@getpaseo/protocol/command-run";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";

// Fork (docs/run-tells.md): "Tell the agent when it ends", with real terminals and a real daemon.
// Only the agent is a fake, so what it is prompted with can be read.

const BLOCK = "b10cb10c";

let ctx: DaemonTestContext;
let owner: DaemonClient;
let home: string;
let cwd: string;
let prompts: string[];
// A prompt saying "long turn" keeps its turn running until the test ends it.
let longTurn: PromiseWithResolvers<void>;

async function startDaemon(): Promise<void> {
  ctx = await createDaemonTestContext({
    paseoHomeRoot: home,
    workDir: cwd,
    cleanup: false,
    agentClients: createTestAgentClients({
      onStartTurn: (prompt) =>
        prompts.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt)),
      beforeTurnComplete: async (prompt) => {
        if (String(prompt).includes("long turn")) await longTurn.promise;
      },
    }),
  });
  owner = await connect();
}

async function connect(): Promise<DaemonClient> {
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${ctx.daemon.port}/ws`,
    clientType: "browser",
  });
  await client.connect();
  return client;
}

async function stopDaemon(): Promise<void> {
  await owner.close();
  await ctx.cleanup();
}

beforeEach(async () => {
  longTurn = Promise.withResolvers<void>();
  prompts = [];
  home = await createTempDir("run-tells-home-", { cleanup: "manual" });
  cwd = await createTempDir("run-tells-cwd-", { cleanup: "manual" });
  await startDaemon();
});

afterEach(async () => {
  longTurn.resolve();
  await stopDaemon();
  await removeTempDir(home);
  await removeTempDir(cwd);
}, 60_000);

async function createChat(): Promise<{ agentId: string; workspaceId: string }> {
  const chat = await owner.createAgent({ provider: "codex", cwd, initialPrompt: "Hello" });
  await owner.waitForFinish(chat.id, 30_000);
  return { agentId: chat.id, workspaceId: chat.workspaceId! };
}

/** Opens a run's terminal and types the command, as the Run box does. */
async function startRun(input: {
  id: string;
  command: string;
  workspaceId: string;
  /** Called while the terminal is open and nothing runs yet. */
  onOpened?: (run: { runId: string; terminalId: string; command: string }) => Promise<unknown>;
}): Promise<{ runId: string; terminalId: string; command: string }> {
  const { id, command, workspaceId } = input;
  const runId = `paseo-run-${id}`;
  const { terminal, error } = await owner.createTerminal(
    cwd,
    formatRunName(command, BLOCK, runId),
    undefined,
    { workspaceId },
  );
  if (!terminal) throw new Error(error ?? "No terminal");
  const run = { runId, terminalId: terminal.id, command };
  await input.onOpened?.(run);
  await vi.waitFor(async () => {
    const { lines } = await owner.captureTerminal(terminal.id, { stripAnsi: true });
    expect(lines.join("").trim()).not.toBe("");
  }, 10_000);
  const line = [
    `printf '\\n[start %s] %s\\n' "$(date +%s)" ${runId}`,
    `{ ${command}; }`,
    `printf '\\n[exit %s %s] %s\\n\\033]633;D;0\\007' "$?" "$(date +%s)" ${runId}`,
  ].join("; ");
  owner.sendTerminalInput(terminal.id, { type: "input", data: `${line}\r` });
  return run;
}

const notices = () => prompts.filter((prompt) => prompt.includes('kind="command-ended"'));

/** Long enough for a message that should not come. */
const wait = (ms = 1500) => new Promise((resolve) => setTimeout(resolve, ms));

test("a command that ends wakes the idle chat, with every app closed", async () => {
  const { agentId, workspaceId } = await createChat();
  await startRun({
    id: "one",
    command: "sleep 2; seq 1 60; (exit 3)",
    workspaceId,
    onOpened: (run) => owner.setAgentRunTell({ agentId, block: BLOCK, tell: true, run }),
  });
  const waiting = await owner.fetchAgent(agentId);
  expect(waiting?.agent.runTells).toMatchObject([{ block: BLOCK, tell: true }]);
  expect(waiting?.agent.backgroundWork?.count).toBe(1);
  await owner.close();

  await vi.waitFor(() => expect(notices()).toHaveLength(1), 15_000);
  owner = await connect();
  const [notice] = notices();
  expect(notice).toContain("failed with exit code 3");
  expect(notice).toContain("Last 40 lines of the output:");
  expect(notice).toContain("\n21\n22\n");
  expect(notice).not.toContain("\n20\n");

  await owner.waitForFinish(agentId, 30_000);
  const { entries } = await owner.fetchAgentTimeline(agentId, { direction: "tail", limit: 50 });
  const rows = entries.map((entry) => entry.item);
  expect(rows).toContainEqual(
    expect.objectContaining({ type: "tool_call", name: "command_ended" }),
  );
  // Nothing in the chat reads as the owner's.
  expect(rows.filter((item) => item.type === "user_message")).toHaveLength(1);
  const after = (await owner.fetchAgent(agentId))?.agent;
  expect(after?.runTells).toMatchObject([{ block: BLOCK, tell: true, told: true }]);
  expect(after?.backgroundWork?.count ?? 0).toBe(0);
}, 60_000);

test("a busy chat hears it after its turn, behind the owner's own queued message", async () => {
  const { agentId, workspaceId } = await createChat();
  await owner.sendAgentMessage(agentId, "a long turn");
  await owner.sendAgentMessage(agentId, "mine first", { activeTurnBehavior: "queue" });
  await startRun({
    id: "two",
    command: "echo quick",
    workspaceId,
    onOpened: (run) => owner.setAgentRunTell({ agentId, block: BLOCK, tell: true, run }),
  });
  await vi.waitFor(async () => {
    expect((await owner.fetchAgent(agentId))?.agent.runTells?.[0]?.told).toBe(true);
  }, 15_000);
  expect(notices()).toHaveLength(0);

  longTurn.resolve();
  await vi.waitFor(() => expect(notices()).toHaveLength(1), 15_000);
  const all = prompts.join("\n");
  expect(all.indexOf("mine first")).toBeGreaterThan(-1);
  expect(all.indexOf("mine first")).toBeLessThan(all.indexOf('kind="command-ended"'));
}, 60_000);

/** Gives the chat C1 and the to-do that waits for it. */
async function listCommand(agentId: string, command: string): Promise<string> {
  for (const line of [`C1: \`${command}\``, "Left to do: **You:** run C1"]) {
    await owner.sendAgentMessage(agentId, `respond with exactly: ${line}`);
    await owner.waitForFinish(agentId, 30_000);
  }
  return vi.waitFor(async () => {
    const todo = (await owner.fetchAgent(agentId))?.agent.ownerTodos?.[0];
    expect(todo?.commands).toHaveLength(1);
    return todo!.id;
  }, 10_000);
}

test("a Ctrl-C reads as stopped and ticks nothing, even when the program then ends well", async () => {
  const { agentId, workspaceId } = await createChat();
  const command = "bash server.sh";
  await writeFile(
    join(cwd, "server.sh"),
    "trap 'exit 0' INT; echo ready-now; while :; do sleep 0.2; done",
  );
  const todoId = await listCommand(agentId, command);
  const run = await startRun({
    id: "ctrl",
    command,
    workspaceId,
    onOpened: (opened) => owner.setAgentRunTell({ agentId, block: BLOCK, tell: true, run: opened }),
  });
  await vi.waitFor(async () => {
    const { lines } = await owner.captureTerminal(run.terminalId, { stripAnsi: true });
    expect(lines.map((line) => line.trim())).toContain("ready-now");
  }, 15_000);
  owner.sendTerminalInput(run.terminalId, { type: "input", data: "\u0003" });
  await vi.waitFor(() => expect(notices()).toHaveLength(1), 15_000);
  expect(notices()[0]).toContain("C1 was stopped by hand (Ctrl-C, exit code 0)");

  // The app he pressed Stop in saw exit 0 too, and says so.
  const report = { agentId, todoId, label: "C1", exitCode: 0, runId: run.runId };
  expect(await owner.reportAgentTodoRun(report)).toEqual({ accepted: true, ticked: false });
  const agent = (await owner.fetchAgent(agentId))?.agent;
  expect(agent?.ownerTodos).toMatchObject([{ id: todoId }]);
  expect(agent?.runResults ?? []).toEqual([]);
}, 60_000);

test("closing the terminal reads as stopped, a flip off and an archive as nothing", async () => {
  const { agentId, workspaceId } = await createChat();
  const arm = (run: { runId: string; terminalId: string; command: string }) =>
    owner.setAgentRunTell({ agentId, block: BLOCK, tell: true, run });

  const off = await startRun({ id: "off", command: "sleep 1", workspaceId, onOpened: arm });
  await owner.setAgentRunTell({ agentId, block: BLOCK, tell: false, run: off });
  await wait(2500);
  expect(notices()).toHaveLength(0);

  const closed = await startRun({ id: "closed", command: "sleep 60", workspaceId, onOpened: arm });
  await owner.killTerminal(closed.terminalId);
  await vi.waitFor(() => expect(notices()).toHaveLength(1), 15_000);
  expect(notices()[0]).toContain("its terminal was closed");
  await owner.waitForFinish(agentId, 30_000);

  await startRun({ id: "gone", command: "sleep 1", workspaceId, onOpened: arm });
  await owner.archiveAgent(agentId);
  await wait(2500);
  expect(notices()).toHaveLength(1);
}, 60_000);

test("a restart that takes the terminal says the run was lost", async () => {
  const { agentId, workspaceId } = await createChat();
  await startRun({
    id: "lost",
    command: "sleep 60",
    workspaceId,
    onOpened: (run) => owner.setAgentRunTell({ agentId, block: BLOCK, tell: true, run }),
  });
  await stopDaemon();
  expect(notices()).toHaveLength(0);

  await startDaemon();
  await vi.waitFor(() => expect(notices()).toHaveLength(1), 20_000);
  expect(notices()[0]).toContain("the run was lost, result unknown");
}, 90_000);

test("a host answers another host that waits for a run, and calls a gone terminal lost", async () => {
  const { workspaceId } = await createChat();
  const run = await startRun({ id: "far", command: "sleep 1; echo done", workspaceId });
  const { terminalId, runId } = run;
  expect(await owner.waitForRunEnd({ terminalId, runId })).toMatchObject({
    outcome: "exited",
    exitCode: 0,
    lines: ["done"],
  });
  await owner.killTerminal(terminalId);
  expect(await owner.waitForRunEnd({ terminalId, runId })).toMatchObject({ outcome: "lost" });
}, 60_000);
