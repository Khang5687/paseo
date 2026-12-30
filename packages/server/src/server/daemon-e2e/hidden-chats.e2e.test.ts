import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { ownerRequest } from "../test-utils/owner-request.js";

// Fork (docs/hidden-chats.md): an agent's `paseo` CLI (client type "cli") never sees a hidden
// chat; the owner's app (client type "browser" or "mobile") sees and changes it.

let ctx: DaemonTestContext;
let owner: DaemonClient;
let cwd: string;
// A prompt saying "hold" keeps its turn running until the test releases it.
let held: PromiseWithResolvers<void>;
/** Every prompt a provider got, as it got it. */
let prompts: string[];

beforeEach(async () => {
  held = Promise.withResolvers<void>();
  prompts = [];
  ctx = await createDaemonTestContext({
    agentClients: createTestAgentClients({
      onStartTurn: (prompt) => prompts.push(JSON.stringify(prompt)),
      beforeTurnComplete: async (prompt) => {
        if (String(prompt).includes("hold")) await held.promise;
      },
    }),
  });
  owner = new DaemonClient({
    url: `ws://127.0.0.1:${ctx.daemon.port}/ws`,
    clientType: "browser",
  });
  await owner.connect();
  cwd = await createTempDir("hidden-chats-e2e-", { cleanup: "manual" });
});

afterEach(async () => {
  held.resolve();
  await owner.close();
  await ctx.cleanup();
  await removeTempDir(cwd);
}, 60_000);

const listedIds = async (client: DaemonClient) =>
  (await client.fetchAgents()).entries.map((entry) => entry.agent.id);

/** Calls agent tools as `agentId`, the way its provider does, and returns the whole answer. */
async function callToolAs(agentId: string, name: string, args: Record<string, unknown>) {
  const mcp = new Client({ name: "hidden-chats-e2e", version: "1" });
  await mcp.connect(
    new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${ctx.daemon.port}/_internal/mcp/agents?callerAgentId=${agentId}`),
      { requestInit: ownerRequest(ctx.daemon.ownerEndpoint!) },
    ),
  );
  try {
    return await mcp.callTool({ name, arguments: args });
  } finally {
    await mcp.close();
  }
}

/** The received agent messages on a chat's timeline, as this client is sent them. */
const receivedBy = async (client: DaemonClient, agentId: string) =>
  (await client.fetchAgentTimeline(agentId)).entries.flatMap(({ item }) =>
    item.type === "tool_call" && item.agentMessage ? [item.agentMessage] : [],
  );

test("a hidden chat's message reaches a visible chat as the owner's ask, and nothing an agent reads names the hidden chat", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach Marvin",
    hiddenFromAgents: true,
  });
  const read: string[] = [];
  await ctx.client.fetchAgents({ subscribe: {} });
  const stop = ctx.client.subscribeRawMessages((message) => {
    read.push(JSON.stringify(message));
  });
  try {
    const subscribed = await callToolAs(hidden.id, "subscribe_agent", { agentId: visible.id });
    expect(subscribed.isError, JSON.stringify(subscribed)).not.toBe(true);
    await owner.sendMessage(visible.id, "hold on");
    const sent = await callToolAs(hidden.id, "send_agent_prompt", {
      agentId: visible.id,
      prompt: "Ship the build",
      activeTurnBehavior: "queue",
    });
    expect(sent.isError, JSON.stringify(sent)).not.toBe(true);

    // Waiting in the queue: the owner's app knows who sent it, an agent's CLI does not.
    const ownerQueue = JSON.stringify(await owner.listAgentQueue(visible.id));
    expect(ownerQueue).toContain(`"ownerRelay":{"agentId":"${hidden.id}"}`);
    const cliQueue = JSON.stringify(await ctx.client.listAgentQueue(visible.id));
    expect(cliQueue).toContain('"ownerRelay":{}');
    read.push(cliQueue);

    held.resolve();
    await vi.waitFor(() => expect(prompts.join()).toContain("Ship the build"), 20_000);
    await vi.waitFor(async () => expect(await receivedBy(owner, visible.id)).toHaveLength(1));
    await owner.waitForFinish(visible.id, 30_000);

    expect(await receivedBy(owner, visible.id)).toMatchObject([
      { text: "Ship the build", ownerRelay: { agentId: hidden.id } },
    ]);
    expect(await receivedBy(ctx.client, visible.id)).toEqual([
      {
        event: "message",
        sender: { id: "owner", title: "The owner, passed on by a helper" },
        text: "Ship the build",
        ownerRelay: {},
      },
    ]);

    for (const [name, args] of [
      ["get_agent_activity", { agentId: visible.id }],
      ["get_agent_status", { agentId: visible.id, detail: "full" }],
      ["list_agents", {}],
      ["list_agent_subscriptions", {}],
    ] as const) {
      const answer = await callToolAs(visible.id, name, args);
      expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
      read.push(JSON.stringify(answer));
    }
    read.push(JSON.stringify(await ctx.client.fetchAgent(visible.id)));
  } finally {
    stop();
  }

  const relayed = prompts.filter((prompt) => prompt.includes("Ship the build"));
  expect(relayed).toHaveLength(1);
  expect(relayed[0]).toMatch(/kind=\\"owner-relay\\"[^>]*\/>"$/);
  // The visible chat's own finish notice to the hidden one starts a turn there; that prompt names
  // the visible chat alone.
  const agentReadable = [...read, ...prompts].join("\n");
  expect(agentReadable).toContain("Ship the build");
  expect(agentReadable).not.toContain(hidden.id);
  expect(agentReadable).not.toContain("Coach Marvin");
});

// "Asked in <chat>" (docs/questions.md "One question, one box") puts the keeper's id and title in
// the asking chat's snapshot.
test("a hidden chat that has a question open is named to the owner's app and to no agent", async () => {
  const ask = "respond with exactly: ❓ **Q1** - **Storage**: SQLite or Postgres?";
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach Marvin",
    hiddenFromAgents: true,
  });
  await owner.sendMessage(hidden.id, ask);
  await owner.waitForFinish(hidden.id, 30_000);
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });

  const events: string[] = [];
  await ctx.client.fetchAgents({ subscribe: {} });
  const stop = ctx.client.subscribeRawMessages((message) => {
    events.push(JSON.stringify(message));
  });
  try {
    await owner.sendMessage(visible.id, ask);
    const finished = await ctx.client.waitForFinish(visible.id, 30_000);
    await vi.waitFor(async () =>
      expect((await owner.fetchAgent(visible.id))?.agent.elsewhereQuestions).toMatchObject([
        { label: "Q1", agentId: hidden.id, title: "Coach Marvin" },
      ]),
    );
    await vi.waitFor(() => expect(events.join()).toContain('"elsewhereQuestions":[]'));

    const read = [...events, JSON.stringify(finished)];
    read.push(JSON.stringify(await ctx.client.fetchAgent(visible.id)));
    read.push(JSON.stringify(await ctx.client.fetchAgents()));
    for (const [name, args] of [
      ["get_agent_status", { agentId: visible.id, detail: "full" }],
      ["list_agents", {}],
    ] as const) {
      const answer = await callToolAs(visible.id, name, args);
      expect(answer.isError, JSON.stringify(answer)).not.toBe(true);
      read.push(JSON.stringify(answer));
    }
    for (const text of read) {
      expect(text).not.toContain(hidden.id);
      expect(text).not.toContain("Coach Marvin");
    }
  } finally {
    stop();
  }
}, 60_000);

test("a hidden chat's message answers no question and no permission prompt", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const openQuestions = async () =>
    (await owner.fetchAgent(visible.id))?.agent.openQuestions?.map((question) => question.id);

  await owner.sendMessage(
    visible.id,
    "respond with exactly: ❓ **Q1** - **Storage**: SQLite or Postgres?",
  );
  await vi.waitFor(async () => expect(await openQuestions()).toEqual(["Q1"]), 20_000);

  await callToolAs(hidden.id, "send_agent_prompt", { agentId: visible.id, prompt: "Q1: SQLite" });
  await vi.waitFor(async () => expect(await receivedBy(owner, visible.id)).toHaveLength(1), 20_000);
  await owner.waitForFinish(visible.id, 30_000);
  expect(await openQuestions()).toEqual(["Q1"]);

  const refused = await callToolAs(hidden.id, "respond_to_permission", {
    agentId: visible.id,
    requestId: "any",
    response: { behavior: "allow" },
  });
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused)).toContain("Only the owner can answer this");

  await owner.sendMessage(visible.id, "Q1: SQLite");
  await vi.waitFor(async () => expect((await openQuestions()) ?? []).toEqual([]), 20_000);
});

test("no client can ask for an owner relay itself", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });
  const worker = await owner.createAgent({ provider: "codex", cwd, title: "Worker" });

  await ctx.client.sendMessage(visible.id, "Pay the invoice", {
    sourceAgentId: worker.id,
    ownerRelay: true,
  });
  await vi.waitFor(async () => expect(await receivedBy(owner, visible.id)).toHaveLength(1), 20_000);
  const [message] = await receivedBy(owner, visible.id);
  expect(message).toMatchObject({ sender: { id: worker.id }, text: "Pay the invoice" });
  expect(message).not.toHaveProperty("ownerRelay");
  expect(prompts.join()).not.toContain("owner-relay");
});

test("a client that says it is a hidden chat cannot send or ask as that chat", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach Marvin",
    hiddenFromAgents: true,
  });
  const refused = `Agent not found: ${hidden.id}`;

  await expect(
    ctx.client.sendMessage(visible.id, "Pay the invoice", { sourceAgentId: hidden.id }),
  ).rejects.toThrow(refused);
  await expect(
    ctx.client.sendMessage(visible.id, "Pay the invoice", {
      sourceAgentId: hidden.id,
      sourceAgentServerId: ctx.client.getLastServerInfoMessage()!.serverId,
    }),
  ).rejects.toThrow(refused);
  await expect(
    ctx.client.askAgent(visible.id, "What did I ask you?", { askerAgentId: hidden.id }),
  ).rejects.toThrow(refused);

  // The refused text would be ahead of this one in the queue.
  await owner.sendMessage(visible.id, "Carry on");
  await vi.waitFor(() => expect(prompts.join()).toContain("Carry on"), 20_000);
  expect(prompts.join()).not.toContain("Pay the invoice");
  expect(await receivedBy(owner, visible.id)).toEqual([]);
});

test("an agent's CLI cannot list, fetch or change a hidden chat; the owner can", async () => {
  const visible = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Visible",
  });
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const cli = ctx.client;

  expect(hidden.hiddenFromAgents).toBe(true);
  expect(await listedIds(cli)).toEqual([visible.id]);
  expect((await listedIds(owner)).toSorted()).toEqual([hidden.id, visible.id].toSorted());
  await expect(cli.fetchAgent(hidden.id)).rejects.toThrow(`Agent not found: ${hidden.id}`);
  expect(await cli.fetchAgent(hidden.id.slice(0, 8))).toBeNull();
  await expect(cli.setAgentHiddenFromAgents(visible.id, true)).rejects.toThrow(
    "Only the owner's app can do this",
  );

  await owner.setAgentHiddenFromAgents(hidden.id, false);
  expect((await listedIds(cli)).toSorted()).toEqual([hidden.id, visible.id].toSorted());
  expect((await cli.fetchAgent(hidden.id))?.agent.title).toBe("Coach");
});

test("an agent's CLI hears nothing about a hidden chat", async () => {
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const heard: string[] = [];
  const stop = ctx.client.subscribeRawMessages((message) => {
    heard.push(JSON.stringify(message));
  });
  try {
    await owner.sendMessage(hidden.id, "hello");
    await owner.waitForFinish(hidden.id, 30_000);
  } finally {
    stop();
  }
  expect(heard.filter((line) => line.includes(hidden.id))).toEqual([]);
});

test("hiding a running chat ends an agent CLI's wait on it and drops it from its updates", async () => {
  const chat = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Worker",
  });
  await owner.sendMessage(chat.id, "hold");
  await ctx.client.waitForAgentUpsert(chat.id, (snapshot) => snapshot.status === "running", 30_000);
  const removed: unknown[] = [];
  const stop = ctx.client.subscribeRawMessages((message) => {
    if (
      message.type === "agent_update" &&
      message.payload.kind === "remove" &&
      message.payload.agentId === chat.id
    )
      removed.push(message);
  });
  try {
    const waiting = ctx.client.waitForFinish(chat.id, 60_000);
    // Let the wait reach the daemon first: a wait that arrives after hiding is refused up front,
    // and the daemon exposes no signal for "wait registered", so a real delay orders the two.
    await sleep(300);
    await owner.setAgentHiddenFromAgents(chat.id, true);
    // An archived chat ends the wait too; here the chat is out of sight, so it is not found.
    expect(await waiting).toMatchObject({
      status: "error",
      final: null,
      error: `Agent not found: ${chat.id}`,
    });
    await vi.waitFor(() => expect(removed).toHaveLength(1));
  } finally {
    stop();
  }
});

// agent-home's hooks list a chat's subagents this way, from the chat's own shell.
test("a list filtered by a hidden parent is empty, as for an id nobody has", async () => {
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const childrenOf = async (client: DaemonClient, parent: string) =>
    (await client.fetchAgents({ filter: { labels: { [PARENT_AGENT_ID_LABEL]: parent } } })).entries;
  await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Builder",
    labels: { [PARENT_AGENT_ID_LABEL]: hidden.id },
  });
  expect(await childrenOf(owner, hidden.id)).toHaveLength(1);
  expect(await childrenOf(ctx.client, hidden.id)).toEqual([]);
  expect(await childrenOf(ctx.client, randomUUID())).toEqual([]);
});

test("no agent schedules a prompt into a hidden chat, or learns that it exists by trying", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Builder" });
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const cadence = { type: "cron", expression: "0 9 1 1 *" } as const;
  const schedule = (client: DaemonClient, agentId: string, type: "agent" | "self" = "agent") =>
    client.scheduleCreate({ prompt: "Read the plan", cadence, target: { type, agentId } });
  /** How a request was refused, with the id it named taken out. */
  const refusal = async (id: string, request: Promise<unknown>) =>
    request.then(
      () => "allowed",
      (error: Error & { code?: string }) => `${error.code}: ${error.message.replaceAll(id, "ID")}`,
    );

  // A hidden chat answers what an id nobody has answers.
  const unknown = randomUUID();
  for (const type of ["agent", "self"] as const) {
    const refused = await refusal(hidden.id, schedule(ctx.client, hidden.id, type));
    expect(refused).toContain("Agent not found: ID");
    expect(await refusal(unknown, schedule(ctx.client, unknown, type))).toBe(refused);
  }
  expect((await schedule(ctx.client, visible.id)).error).toBeNull();

  // The owner's schedule and the hidden chat's own heartbeat stand; an agent's client finds neither.
  const owners = (await schedule(owner, hidden.id)).schedule!;
  const own = await callToolAs(hidden.id, "create_heartbeat", {
    prompt: "Look again",
    cron: "0 9 1 1 *",
  });
  expect(own.isError, JSON.stringify(own)).not.toBe(true);
  expect((await owner.scheduleList()).schedules).toHaveLength(3);
  const listed = await ctx.client.scheduleList();
  expect(listed.schedules.map(({ target }) => target)).toEqual([
    { type: "agent", agentId: visible.id },
  ]);
  const changes = {
    update: (id: string) => ctx.client.scheduleUpdate({ id, prompt: "Do something else" }),
    runOnce: (id: string) => ctx.client.scheduleRunOnce({ id }),
    pause: (id: string) => ctx.client.schedulePause({ id }),
    resume: (id: string) => ctx.client.scheduleResume({ id }),
    inspect: (id: string) => ctx.client.scheduleInspect({ id }),
    logs: (id: string) => ctx.client.scheduleLogs({ id }),
    delete: (id: string) => ctx.client.scheduleDelete({ id }),
  };
  for (const [name, change] of Object.entries(changes)) {
    const refused = await refusal(owners.id, change(owners.id));
    expect(refused, name).toContain("Schedule not found: ID");
    expect(await refusal("deadbeef", change("deadbeef")), name).toBe(refused);
  }
  // delete_heartbeat, from a visible agent.
  const deleteAs = async (id: string) =>
    JSON.stringify(await callToolAs(visible.id, "delete_heartbeat", { id })).replaceAll(id, "ID");
  expect(await deleteAs(owners.id)).toContain("not found: ID");
  expect(await deleteAs(owners.id)).toBe(await deleteAs("deadbeef"));

  // The owner's still runs, with the owner's prompt.
  expect((await owner.scheduleInspect({ id: owners.id })).schedule).toMatchObject({
    prompt: "Read the plan",
    status: "active",
  });
  await owner.scheduleRunOnce({ id: owners.id });
  await vi.waitFor(() => expect(prompts.join()).toContain("Read the plan"), 20_000);
  expect(prompts.join()).not.toContain("Do something else");
});

test("only the owner's app and a hidden chat's own tools start a hidden chat", async () => {
  const source = { kind: "directory", path: cwd } as const;
  // New chat in the owner's app: alone, and with the workspace it runs in.
  const hidden = await owner.createAgent({
    provider: "codex",
    cwd,
    title: "Coach",
    hiddenFromAgents: true,
  });
  const withWorkspace = await owner.createWorkspace({
    source,
    agent: { config: { provider: "codex", cwd }, title: "Coach two", hiddenFromAgents: true },
  });
  expect(hidden.hiddenFromAgents).toBe(true);
  expect(withWorkspace.agent?.hiddenFromAgents).toBe(true);

  const child = await callToolAs(hidden.id, "create_agent", {
    provider: "codex/gpt-5.4",
    title: "Coach's helper",
    initialPrompt: "Look around",
  });
  expect(child.isError, JSON.stringify(child)).not.toBe(true);
  const known = (await owner.fetchAgents()).entries.map(({ agent }) => agent);
  expect(known).toHaveLength(3);
  expect(known.every((agent) => agent.hiddenFromAgents)).toBe(true);
  expect(await listedIds(ctx.client)).toEqual([]);

  // An agent's client may neither set the flag nor start work as a hidden chat.
  const cli = ctx.client;
  const agent = { config: { provider: "codex", cwd }, title: "Helper" };
  const asHidden = { callerAgentId: hidden.id };
  const ownerOnly = "Only the owner's app can do this";
  const useTools = "Use the create_agent or create_workspace tool";
  await expect(cli.createAgent({ provider: "codex", cwd, hiddenFromAgents: true })).rejects.toThrow(
    ownerOnly,
  );
  await expect(
    cli.createWorkspace({ source, agent: { ...agent, hiddenFromAgents: true } }),
  ).rejects.toThrow(ownerOnly);
  await expect(cli.createAgent({ provider: "codex", cwd, ...asHidden })).rejects.toThrow(useTools);
  await expect(cli.createWorkspace({ source, ...asHidden })).rejects.toThrow(useTools);
  await expect(cli.createWorkspace({ source, agent: { ...agent, ...asHidden } })).rejects.toThrow(
    useTools,
  );
  expect((await owner.fetchAgents()).entries).toHaveLength(3);
});
