import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";

// Fork: a script's `paseo send` carries no sender and opens with `system-agent-home`. It is not the
// owner's message (SCRIPT_MESSAGE in agent-manager.ts).

const REPORT = '<system-agent-home kind="script">\n#1 is READY.\n</system-agent-home>';

let ctx: DaemonTestContext;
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
  cwd = await createTempDir("script-message-e2e-", { cleanup: "manual" });
});

afterEach(async () => {
  held.resolve();
  await ctx.cleanup();
  await removeTempDir(cwd);
}, 60_000);

const reportsSeen = () => prompts.filter((prompt) => prompt.includes("#1 is READY")).length;

test("a script's message wakes an idle chat and waits in one on hold until the owner writes", async () => {
  // Pausing a main agent puts it on hold.
  const { id } = await ctx.client.createAgent({ provider: "codex", cwd, labels: { role: "main" } });

  await ctx.client.sendAgentMessage(id, REPORT);
  await vi.waitFor(() => expect(reportsSeen()).toBe(1));
  await ctx.client.waitForFinish(id);

  await ctx.client.setAgentPaused(id, true);
  await ctx.client.sendAgentMessage(id, REPORT);
  expect((await ctx.client.fetchAgent(id))?.agent.pausedBy).toBe(id);
  expect(reportsSeen()).toBe(1);

  await ctx.client.sendAgentMessage(id, "carry on");
  await vi.waitFor(() => expect(reportsSeen()).toBe(2));
  expect((await ctx.client.fetchAgent(id))?.agent.pausedAt).toBeUndefined();
});

test.each([
  ["running turn", "hold"],
  ["compaction", "/compact hold"],
])("a script's message leaves a %s to finish, then arrives", async (_name, prompt) => {
  const { id } = await ctx.client.createAgent({ provider: "codex", cwd });
  const canceled: string[] = [];
  ctx.client.on("agent_stream", ({ payload }) => {
    if (payload.event.type === "turn_canceled") canceled.push(payload.agentId);
  });
  await ctx.client.sendAgentMessage(id, prompt);
  await vi.waitFor(() => expect(prompts).toHaveLength(1));

  await ctx.client.sendAgentMessage(id, REPORT);
  expect(reportsSeen()).toBe(0);

  held.resolve();
  await vi.waitFor(() => expect(reportsSeen()).toBe(1));
  expect(canceled).toEqual([]);
});
