import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { ownerRequest } from "../test-utils/owner-request.js";

// Fork (docs/pause.md): On hold for a main agent. It takes its subagents with it, asks the owner
// for nothing, and wakes with the ones it held when he writes or taps Resume.

let ctx: DaemonTestContext;
let owner: DaemonClient;
let home: string;
let cwd: string;
/** Every prompt a provider got, as it got it. */
let prompts: string[];
// A prompt saying "long turn" keeps its turn running until the test ends it.
let longTurn: PromiseWithResolvers<void>;

async function startDaemon(): Promise<void> {
  ctx = await createDaemonTestContext({
    paseoHomeRoot: home,
    workDir: cwd,
    cleanup: false,
    agentClients: createTestAgentClients({
      onStartTurn: (prompt) => prompts.push(JSON.stringify(prompt)),
      beforeTurnComplete: async (prompt) => {
        if (String(prompt).includes("long turn")) await longTurn.promise;
      },
    }),
  });
  owner = new DaemonClient({
    url: `ws://127.0.0.1:${ctx.daemon.port}/ws`,
    clientType: "browser",
  });
  await owner.connect();
}

async function stopDaemon(): Promise<void> {
  await owner.close();
  await ctx.cleanup();
}

beforeEach(async () => {
  longTurn = Promise.withResolvers<void>();
  prompts = [];
  home = await createTempDir("chat-hold-home-", { cleanup: "manual" });
  cwd = await createTempDir("chat-hold-cwd-", { cleanup: "manual" });
  await startDaemon();
});

afterEach(async () => {
  longTurn.resolve();
  await stopDaemon();
  await removeTempDir(home);
  await removeTempDir(cwd);
}, 60_000);

async function createChat(title: string, labels: Record<string, string> = {}): Promise<string> {
  const chat = await owner.createAgent({
    provider: "codex",
    cwd,
    title,
    labels,
    initialPrompt: `Hello ${title}`,
  });
  await owner.waitForFinish(chat.id, 30_000);
  return chat.id;
}

const createSubagent = (title: string, parentId: string) =>
  createChat(title, { role: "helper", [PARENT_AGENT_ID_LABEL]: parentId });

/** What the owner's app is told about the chat's pause. */
async function pauseOf(agentId: string) {
  const agent = (await owner.fetchAgent(agentId))?.agent;
  return { paused: Boolean(agent?.pausedAt), by: agent?.pausedBy };
}

const heldBy = (by: string) => ({ paused: true, by });
const PAUSED_ALONE = { paused: true, by: undefined };
const AWAKE = { paused: false, by: undefined };

async function expectPauses(expected: Record<string, object>): Promise<void> {
  await vi.waitFor(async () => {
    const actual: Record<string, object> = {};
    for (const agentId of Object.keys(expected)) actual[agentId] = await pauseOf(agentId);
    expect(actual).toEqual(expected);
  }, 20_000);
}

/** Calls an agent tool as `agentId`, the way its provider does. */
async function callToolAs(agentId: string, name: string, args: Record<string, unknown>) {
  const mcp = new Client({ name: "chat-hold-e2e", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${ctx.daemon.port}/_internal/mcp/agents?callerAgentId=${agentId}`),
      { requestInit: ownerRequest(ctx.daemon.ownerEndpoint!) },
    ),
  );
  try {
    const answer = await mcp.callTool({ name, arguments: args });
    expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
    return answer;
  } finally {
    await mcp.close();
  }
}

test("a hold reaches the whole tree, survives a restart, and Resume wakes only what it held", async () => {
  const main = await createChat("Manager", { role: "main", topic: "ship" });
  const sub = await createSubagent("Builder", main);
  const nested = await createSubagent("Scout", sub);
  const alone = await createSubagent("Parked", main);
  const other = await createChat("Other");
  await owner.setAgentPaused(alone, true);

  await owner.setAgentPaused(main, true);
  const held = {
    [main]: heldBy(main),
    [sub]: heldBy(main),
    [nested]: heldBy(main),
    [alone]: PAUSED_ALONE,
    [other]: AWAKE,
  };
  await expectPauses(held);
  expect((await owner.fetchAgent(main))?.agent.labels).toMatchObject({
    role: "main",
    topic: "ship",
  });

  await callToolAs(other, "send_agent_prompt", { agentId: sub, prompt: "Report back" });

  await stopDaemon();
  await startDaemon();
  await expectPauses(held);
  expect(prompts.join()).not.toContain("Report back");

  await owner.setAgentPaused(main, false);
  await expectPauses({
    [main]: AWAKE,
    [sub]: AWAKE,
    [nested]: AWAKE,
    [alone]: PAUSED_ALONE,
    [other]: AWAKE,
  });
  await vi.waitFor(() => expect(prompts.join()).toContain("Report back"), 20_000);
}, 90_000);

test("the owner's message wakes one held subagent alone, and the main chat's wakes the rest", async () => {
  const main = await createChat("Manager", { role: "main" });
  const first = await createSubagent("Builder", main);
  const second = await createSubagent("Tester", main);
  await owner.setAgentPaused(main, true);
  await expectPauses({
    [main]: heldBy(main),
    [first]: heldBy(main),
    [second]: heldBy(main),
  });

  await owner.sendMessage(first, "Carry on alone");
  await vi.waitFor(() => expect(prompts.join()).toContain("Carry on alone"), 20_000);
  await expectPauses({ [main]: heldBy(main), [first]: AWAKE, [second]: heldBy(main) });

  await owner.sendMessage(main, "Back to work");
  await vi.waitFor(() => expect(prompts.join()).toContain("Back to work"), 20_000);
  await expectPauses({ [main]: AWAKE, [first]: AWAKE, [second]: AWAKE });
}, 60_000);

const moveTo = (agentId: string, parentId: string) =>
  owner.updateAgent(agentId, { labels: { [PARENT_AGENT_ID_LABEL]: parentId } });

test.each([
  ["loaded", async () => undefined],
  [
    "only stored, after a restart",
    async () => {
      await stopDaemon();
      await startDaemon();
    },
  ],
])(
  "archiving a held main agent wakes the subagent that moved away (%s)",
  async (_name, before) => {
    const main = await createChat("Manager", { role: "main" });
    const taker = await createChat("Other manager", { role: "main" });
    const moved = await createSubagent("Builder", main);
    const alone = await createSubagent("Parked", main);
    await owner.setAgentPaused(alone, true);
    await owner.setAgentPaused(main, true);
    await expectPauses({ [moved]: heldBy(main), [alone]: PAUSED_ALONE });
    await moveTo(moved, taker);
    await moveTo(alone, taker);
    await callToolAs(taker, "send_agent_prompt", { agentId: moved, prompt: "Report to me" });
    await before();

    await owner.archiveAgent(main);
    await expectPauses({ [moved]: AWAKE, [alone]: PAUSED_ALONE, [taker]: AWAKE });
    await vi.waitFor(() => expect(prompts.join()).toContain("Report to me"), 20_000);
  },
  90_000,
);

test("Undo brings back a hold whose chats were archived together", async () => {
  const taker = await createChat("Other manager", { role: "main" });
  const main = await createChat("Manager", { role: "main" });
  const workspaceId = (await owner.fetchAgent(main))!.agent.workspaceId!;
  const near = await owner.createAgent({
    provider: "codex",
    cwd,
    workspaceId,
    title: "Builder",
    labels: { role: "helper", [PARENT_AGENT_ID_LABEL]: main },
    initialPrompt: "Hello Builder",
  });
  await owner.waitForFinish(near.id, 30_000);
  await owner.setAgentPaused(main, true);
  const held = { [main]: heldBy(main), [near.id]: heldBy(main) };
  await expectPauses(held);
  await moveTo(near.id, taker);

  const archived = await owner.archiveWorkspace(workspaceId, undefined, { force: true });
  expect(archived.error).toBeNull();
  await owner.undoWorkspaceArchive(workspaceId);
  await vi.waitFor(async () => {
    const open = (await owner.fetchAgents()).entries.map(({ agent }) => agent.id);
    expect(open).toEqual(expect.arrayContaining([main, near.id]));
  }, 20_000);
  await expectPauses(held);
}, 60_000);

test("a chat that is no main agent pauses alone", async () => {
  const chat = await createChat("Helper chat");
  const sub = await createSubagent("Builder", chat);
  await owner.setAgentPaused(chat, true);
  await expectPauses({ [chat]: PAUSED_ALONE, [sub]: AWAKE });
}, 60_000);

test("a subagent started in the held chat's last turn waits, and starts after Resume", async () => {
  const main = await createChat("Manager", { role: "main" });
  await owner.sendMessage(main, "One long turn");
  await vi.waitFor(() => expect(prompts.join()).toContain("One long turn"), 20_000);
  await owner.setAgentPaused(main, true);

  await callToolAs(main, "create_agent", {
    title: "Late builder",
    provider: "codex/gpt-5.4",
    initialPrompt: "Build the late thing",
  });
  const late = (await owner.fetchAgents()).entries.find(
    ({ agent }) => agent.title === "Late builder",
  )?.agent.id;
  if (!late) throw new Error("The late subagent was not created");
  await expectPauses({ [late]: heldBy(main) });
  longTurn.resolve();
  await owner.waitForFinish(main, 30_000);
  expect(prompts.join()).not.toContain("Build the late thing");

  await owner.setAgentPaused(main, false);
  await vi.waitFor(() => expect(prompts.join()).toContain("Build the late thing"), 20_000);
  await expectPauses({ [late]: AWAKE });
}, 60_000);

test("a hold during a compaction lets it end, and keeps the messages that waited for it", async () => {
  const main = await createChat("Manager", { role: "main" });
  const other = await createChat("Other");
  const canceled: string[] = [];
  owner.on("agent_stream", ({ payload }) => {
    if (payload.event.type === "turn_canceled") canceled.push(payload.agentId);
  });
  await owner.sendMessage(main, "/compact long turn");
  await vi.waitFor(() => expect(prompts.join()).toContain("/compact long turn"), 20_000);
  await callToolAs(other, "send_agent_prompt", { agentId: main, prompt: "Report back" });
  await owner.setAgentPaused(main, true);

  longTurn.resolve();
  await owner.waitForFinish(main, 30_000);
  expect(canceled).toEqual([]);
  expect(prompts.join()).not.toContain("Report back");
  expect((await owner.fetchAgent(main))?.agent).toMatchObject({
    status: "idle",
    requiresAttention: false,
    compactingSince: null,
  });

  await owner.setAgentPaused(main, false);
  await vi.waitFor(() => expect(prompts.join()).toContain("Report back"), 20_000);
}, 60_000);

test("a held chat shows no unread mark and counts for nothing, and both come back on Resume", async () => {
  const main = await createChat("Manager", { role: "main" });
  const workspaceId = (await owner.fetchAgent(main))?.agent.workspaceId;
  const asks = async () => {
    const agent = (await owner.fetchAgent(main))?.agent;
    const workspace = (await owner.fetchWorkspaces()).entries.find(({ id }) => id === workspaceId);
    return {
      unread: agent?.requiresAttention,
      questions: agent?.openQuestions?.map((question) => question.id),
      status: workspace?.status,
    };
  };
  await owner.sendMessage(
    main,
    "respond with exactly: ❓ **Q1** - **Storage**: SQLite or Postgres?",
  );
  const waiting = { unread: true, questions: ["Q1"], status: "needs_input" };
  await vi.waitFor(async () => expect(await asks()).toEqual(waiting), 20_000);

  await owner.setAgentPaused(main, true);
  await vi.waitFor(
    async () => expect(await asks()).toEqual({ unread: false, questions: ["Q1"], status: "done" }),
    20_000,
  );

  await owner.setAgentPaused(main, false);
  await vi.waitFor(async () => expect(await asks()).toEqual(waiting), 20_000);
}, 60_000);

test("a turn that ends on hold sends the owner nothing", async () => {
  const main = await createChat("Manager", { role: "main" });
  const alerts: string[] = [];
  const events = owner.observeEvents(["agent_attention_required"], { notifications: true });
  await events.ready;
  events.subscribe({
    snapshot: () => {},
    update: (message) => alerts.push(JSON.stringify(message)),
  });
  try {
    await owner.sendMessage(main, "One long turn");
    await vi.waitFor(() => expect(prompts.join()).toContain("One long turn"), 20_000);
    await owner.setAgentPaused(main, true);
    longTurn.resolve();
    await owner.waitForFinish(main, 30_000);
    // A chat that is not held does alert, so silence above is the hold and not a deaf client.
    const other = await createChat("Other");
    await vi.waitFor(() => expect(alerts.join()).toContain(other), 20_000);
    expect(alerts.join()).not.toContain(main);
  } finally {
    await events.release();
  }
}, 60_000);
