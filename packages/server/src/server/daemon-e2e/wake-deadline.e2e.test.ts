import { afterEach, expect, test } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import type { AgentClient } from "../agent/agent-sdk-types.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { readAllAgentTimelineItems } from "../agent/test-utils/read-timeline.js";

const CHECK_MS = 300;
/** Both tries of the check, and room for a slow test machine. */
const BOUND_MS = 10_000;

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A daemon with sleeping chats, whose provider availability check can lose its answers. */
async function setup() {
  let lostAnswers = 0;
  const prompts: string[] = [];
  const base = createTestAgentClient("claude", {
    onStartTurn: (prompt) => prompts.push(JSON.stringify(prompt)),
  });
  const provider: AgentClient = {
    provider: base.provider,
    capabilities: base.capabilities,
    createSession: (...args) => base.createSession(...args),
    resumeSession: (...args) => base.resumeSession(...args),
    fetchCatalog: (...args) => base.fetchCatalog(...args),
    isAvailable: () => {
      if (lostAnswers === 0) return base.isAvailable();
      lostAnswers -= 1;
      return new Promise<boolean>(() => {});
    },
  };
  const cwd = createTempDirSync("wake-deadline-");
  const handle = await createTestPaseoDaemon({
    agentClients: { claude: provider },
    providerCheckMs: CHECK_MS,
  });
  cleanups.push(() => handle.close());
  const { agentManager } = handle.daemon;
  const client = new DaemonClient({ url: `ws://127.0.0.1:${handle.port}/ws` });
  cleanups.push(() => client.close());
  await client.connect();
  await client.fetchAgents({ subscribe: {} });

  async function createChat(): Promise<string> {
    const agent = await client.createAgent({ provider: "claude", cwd });
    return agent.id;
  }
  /** Puts the chats to sleep and loses the next answers of the availability check. */
  async function freeze(chats: string[], answers: number): Promise<void> {
    for (const id of chats) await agentManager.closeAgent(id);
    agentManager.invalidateProviderAvailability("claude");
    lostAnswers = answers;
  }
  async function connectAs(callerAgentId: string): Promise<Client> {
    const url = `http://127.0.0.1:${handle.port}/_internal/mcp/agents?callerAgentId=${callerAgentId}`;
    const mcp = new Client({ name: "wake-deadline", version: "0.0.0" });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: ownerRequest(handle.ownerEndpoint!),
      }),
    );
    cleanups.push(() => mcp.close());
    return mcp;
  }
  const started = (text: string): boolean => prompts.some((prompt) => prompt.includes(text));
  return { agentManager, client, createChat, freeze, connectAs, started };
}

test("one lost availability answer holds no sleeping chat and no new agent", async () => {
  const { client, createChat, freeze, connectAs, started } = await setup();
  const [caller, first, second] = [await createChat(), await createChat(), await createChat()];
  const mcp = await connectAs(caller);
  await freeze([first, second], 1);

  const [, , created] = await Promise.all([
    client.sendAgentMessage(first, "wake one"),
    client.sendAgentMessage(second, "wake two"),
    mcp.callTool({
      name: "create_agent",
      arguments: {
        relationship: { kind: "subagent" },
        workspace: { kind: "current" },
        title: "Created during the freeze",
        provider: "claude/haiku",
        initialPrompt: "created prompt",
        subscribe: false,
      },
    }),
  ]);

  expect(created.isError ?? false).toBe(false);
  await expect
    .poll(() => ["wake one", "wake two", "created prompt"].map(started), { timeout: BOUND_MS })
    .toEqual([true, true, true]);
}, 60_000);

test("a frozen host answers every caller with an error, and the next message wakes the chat", async () => {
  const { agentManager, client, createChat, freeze, connectAs, started } = await setup();
  const [caller, asleep, prompted] = [await createChat(), await createChat(), await createChat()];
  const mcp = await connectAs(caller);
  const send = (prompt: string, activeTurnBehavior: "steer" | "interrupt") =>
    mcp.callTool({
      name: "send_agent_prompt",
      arguments: { agentId: asleep, prompt, activeTurnBehavior },
    });
  await freeze([asleep, prompted], Number.POSITIVE_INFINITY);

  const noAnswer = /did not answer the availability check/;
  const [direct, created] = await Promise.all([
    client.sendAgentMessage(prompted, "owner prompt").then(
      () => "accepted",
      (error: Error) => error.message,
    ),
    mcp.callTool({
      name: "create_agent",
      arguments: {
        relationship: { kind: "subagent" },
        workspace: { kind: "current" },
        title: "Never created",
        provider: "claude/haiku",
        initialPrompt: "hello",
      },
    }),
    send("kept steer", "steer"),
    send("kept interrupt", "interrupt"),
  ]);
  expect(direct).toMatch(noAnswer);
  expect(created.isError).toBe(true);
  expect(JSON.stringify(created.content)).toMatch(noAnswer);

  // The chat shows the failure, and the agent that wrote hears about each message once.
  await expect
    .poll(
      async () =>
        (await readAllAgentTimelineItems(agentManager, asleep)).map((item) => JSON.stringify(item)),
      { timeout: BOUND_MS },
    )
    .toContainEqual(expect.stringMatching(/could not wake up/));
  await expect.poll(() => started("could not wake up for"), { timeout: BOUND_MS }).toBe(true);

  await freeze([], 0);
  await client.sendAgentMessage(asleep, "after the thaw");
  await expect
    .poll(() => ["kept steer", "kept interrupt", "after the thaw"].map(started), {
      timeout: BOUND_MS,
    })
    .toEqual([true, true, true]);
}, 60_000);
