import { afterEach, expect, test } from "vitest";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { readAllAgentTimelineItems } from "../agent/test-utils/read-timeline.js";

const WITHIN = { timeout: 10_000 };
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A chat whose provider refuses to start turns until the limit is over. */
async function setup() {
  // With `limitHit` a turn starts and fails once it resolves.
  const provider: { isLimited: boolean; tries: number; limitHit?: Promise<void> } = {
    isLimited: true,
    tries: 0,
  };
  let emit: (event: AgentStreamEvent) => void = () => {};
  const sent: string[] = [];
  const handle = await createTestPaseoDaemon({
    agentClients: {
      claude: createTestAgentClient("claude", {
        onStartTurn: (prompt) => {
          provider.tries += 1;
          if (provider.isLimited) throw new Error("usage limit reached");
          sent.push(JSON.stringify(prompt));
        },
        onSession: (session) => {
          emit = (event) => session.emit(event);
        },
        beforeTurnComplete: async () => {
          if (!provider.limitHit) return;
          await provider.limitHit;
          emit({ type: "turn_failed", provider: "claude", error: "You've hit your usage limit" });
        },
      }),
    },
  });
  cleanups.push(() => handle.close());
  const client = new DaemonClient({ url: `ws://127.0.0.1:${handle.port}/ws` });
  cleanups.push(() => client.close());
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  const { id } = await client.createAgent({
    provider: "claude",
    cwd: createTempDirSync("refused-queued-message-"),
  });
  const { agentManager } = handle.daemon;
  return {
    client,
    id,
    provider,
    queue: (text: string) => client.sendAgentMessage(id, text, { activeTurnBehavior: "queue" }),
    timesSent: (text: string) => sent.join().split(text).length - 1,
    /** The chat as a client reads it. */
    timeline: async () =>
      (await client.fetchAgentTimeline(id, { direction: "tail", limit: 0 })).entries.map(
        ({ item }) => item,
      ),
    chat: async () =>
      (await readAllAgentTimelineItems(agentManager, id)).flatMap((item) => {
        if (item.type === "user_message") return [`him: ${item.text}`];
        if (item.type === "notification") return [`${item.level}: ${item.message}`];
        return item.type === "assistant_message" && item.text.includes("limit") ? [item.text] : [];
      }),
  };
}

test("a refused queued message is in the chat only once it went out, and goes out once", async () => {
  const { client, id, provider, queue, timesSent, chat } = await setup();
  await queue("alpha");
  await expect.poll(() => provider.tries, WITHIN).toBe(1);
  await expect.poll(chat, WITHIN).not.toEqual([]);
  expect(await chat()).toEqual([expect.stringMatching(/^error: .*usage limit reached/)]);

  // The end of the limit sends nothing by itself.
  provider.isLimited = false;
  await new Promise((resolve) => setTimeout(resolve, 3_000));
  expect(provider.tries).toBe(1);

  await client.setAgentQueuePaused(id, false);
  await expect.poll(() => timesSent("alpha"), WITHIN).toBe(1);
  await expect.poll(chat, WITHIN).toEqual([expect.stringMatching(/^error: /), "him: alpha"]);
}, 60_000);

test("a refused direct message says that its sender has it back", async () => {
  const { client, id, provider, timeline } = await setup();
  await expect(client.sendAgentMessage(id, "alpha")).rejects.toThrow("usage limit reached");
  const messages = async () =>
    (await timeline()).flatMap((item) =>
      item.type === "user_message" ? [{ text: item.text, returned: item.returned }] : [],
    );
  await expect.poll(messages, WITHIN).toEqual([{ text: "alpha", returned: true }]);

  provider.isLimited = false;
  await client.sendAgentMessage(id, "alpha");
  await expect
    .poll(messages, WITHIN)
    .toEqual([{ text: "alpha", returned: true }, { text: "alpha" }]);
}, 60_000);

test("a direct message after a refused one takes neither message twice", async () => {
  const { provider, client, id, queue, timesSent, chat } = await setup();
  await queue("alpha");
  await expect.poll(async () => (await chat()).length, WITHIN).toBe(1);
  await queue("beta");
  await expect.poll(() => provider.tries, WITHIN).toBe(2);
  // The same refusal again adds no second line.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await chat()).toEqual([expect.stringMatching(/^error: /)]);

  provider.isLimited = false;
  await client.sendAgentMessage(id, "gamma");
  await expect.poll(() => ["alpha", "beta", "gamma"].map(timesSent), WITHIN).toEqual([1, 1, 1]);
  await expect
    .poll(async () => (await chat()).slice(1).toSorted(), WITHIN)
    .toEqual(["him: alpha", "him: beta", "him: gamma"]);
}, 60_000);

test("a turn that runs into the usage limit holds the messages behind it", async () => {
  const { provider, client, id, queue, chat, timesSent } = await setup();
  let hitLimit = () => {};
  provider.isLimited = false;
  provider.limitHit = new Promise((resolve) => {
    hitLimit = resolve;
  });
  await client.sendAgentMessage(id, "alpha");
  await queue("beta");
  await queue("gamma");
  hitLimit();
  await expect
    .poll(async () => await client.listAgentQueue(id), WITHIN)
    .toMatchObject({ held: true, heldReason: "You've hit your usage limit" });
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  expect(provider.tries).toBe(1);
  expect((await chat()).filter((line) => !line.startsWith("Hello"))).toEqual([
    "him: alpha",
    "[System Error] You've hit your usage limit",
  ]);

  provider.limitHit = undefined;
  await client.setAgentQueuePaused(id, false);
  await expect.poll(() => ["beta", "gamma"].map(timesSent), WITHIN).toEqual([1, 1]);
}, 60_000);

test("a limit with nothing waiting leaves the queue open for the next message", async () => {
  const { provider, client, id, queue, chat, timesSent } = await setup();
  provider.isLimited = false;
  provider.limitHit = Promise.resolve();
  await client.sendAgentMessage(id, "alpha");
  await expect.poll(async () => (await chat()).at(-1), WITHIN).toMatch(/usage limit/);
  provider.limitHit = undefined;
  await queue("beta");
  await expect.poll(() => timesSent("beta"), WITHIN).toBe(1);
}, 60_000);
