import { afterEach, beforeEach, expect, test } from "vitest";
import { splitTodoRunResults } from "@getpaseo/protocol/owner-todo-commands";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createMessageCollector, type MessageCollector } from "../test-utils/message-collector.js";

// A to-do Run's result waits on the chat as a chip on every device and goes with the owner's
// next message (owner decisions Q606, Q607).

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let ctx: DaemonTestContext;
let clientB: DaemonClient;
let onB: MessageCollector;
let cwd: string;
/** Holds a turn open while it is unsettled. */
let turnGate: Promise<void>;

beforeEach(async () => {
  turnGate = Promise.resolve();
  ctx = await createDaemonTestContext({
    agentClients: createTestAgentClients({
      beforeSetMode: async (modeId) => {
        if (modeId === "broken") throw new Error("Requested mode failure");
      },
      beforeTurnComplete: () => turnGate,
    }),
  });
  clientB = new DaemonClient({ url: `ws://127.0.0.1:${ctx.daemon.port}/ws` });
  await clientB.connect();
  await clientB.fetchAgents({ subscribe: {} });
  onB = createMessageCollector(clientB);
  cwd = createTempDirSync("daemon-e2e-run-result-", { cleanup: "manual" });
});

afterEach(async () => {
  onB.unsubscribe();
  await clientB.close();
  await ctx.cleanup();
  removeTempDirSync(cwd);
}, 60000);

/** The newest snapshot of the agent client B was sent. */
function latestOnB(agentId: string): AgentSnapshotPayload | null {
  for (let index = onB.messages.length - 1; index >= 0; index -= 1) {
    const message = onB.messages[index];
    if (
      message.type === "agent_update" &&
      message.payload.kind === "upsert" &&
      message.payload.agent.id === agentId
    )
      return message.payload.agent;
  }
  return null;
}

/** Resolves on the first snapshot client B holds or is sent that matches. */
async function waitOnB(
  agentId: string,
  predicate: (agent: AgentSnapshotPayload) => boolean,
): Promise<AgentSnapshotPayload> {
  const { promise, resolve } = Promise.withResolvers<AgentSnapshotPayload>();
  const check = () => {
    const agent = latestOnB(agentId);
    if (agent && predicate(agent)) resolve(agent);
  };
  const unsubscribe = clientB.subscribeRawMessages(check);
  check();
  try {
    return await promise;
  } finally {
    unsubscribe();
  }
}

async function userMessages(agentId: string): Promise<string[]> {
  const timeline = await ctx.client.fetchAgentTimeline(agentId, { limit: 100 });
  return timeline.entries.flatMap(({ item }) => (item.type === "user_message" ? [item.text] : []));
}

/** A chat whose reply lists the to-do `run C1`, with C1's command from the reply before. */
async function chatWithCommandTodo() {
  const agent = await ctx.client.createAgent({ provider: "codex", cwd, title: "Run chips" });
  await ctx.client.sendMessage(agent.id, "respond with exactly: C1: `echo hi`");
  await ctx.client.waitForFinish(agent.id, 10000);
  await ctx.client.sendMessage(agent.id, "respond with exactly: Left to do: **You:** run C1");
  await ctx.client.waitForFinish(agent.id, 10000);
  const listed = await waitOnB(agent.id, (snapshot) =>
    Boolean(snapshot.ownerTodos?.[0]?.commands?.length),
  );
  return { agentId: agent.id, todo: listed.ownerTodos![0]! };
}

test("a run's end sends nothing and leaves a chip every device sees; ✕ drops it everywhere", async () => {
  const { agentId, todo } = await chatWithCommandTodo();
  const before = await userMessages(agentId);

  const ran = await ctx.client.reportAgentTodoRun({
    agentId,
    todoId: todo.id,
    label: "C1",
    exitCode: 1,
    runId: "paseo-run-one",
    output: { lines: ["\u001b[31mFAIL x.test.ts\u001b[0m"] },
  });
  expect(ran.accepted).toBe(true);

  const shown = await waitOnB(agentId, (snapshot) => (snapshot.runResults?.length ?? 0) === 1);
  expect(shown.runResults?.[0]).toMatchObject({
    id: "paseo-run-one",
    label: "C1",
    exitCode: 1,
    lines: ["FAIL x.test.ts"],
  });
  expect(await userMessages(agentId)).toEqual(before);

  // Client A drops it; client B loses the chip.
  expect(await ctx.client.dropAgentRunResult({ agentId, runId: "paseo-run-one" })).toBe(true);
  await waitOnB(agentId, (snapshot) => !snapshot.runResults);
  expect(await clientB.dropAgentRunResult({ agentId, runId: "paseo-run-one" })).toBe(false);
  expect(await userMessages(agentId)).toEqual(before);
});

test("a sent run of any command waits once on every device, and a message may carry only it", async () => {
  const { agentId } = await chatWithCommandTodo();
  const before = await userMessages(agentId);
  const command = "/opt/type-login shop --code\necho '```'";
  const run = {
    agentId,
    command: `\n${command}\n`,
    exitCode: 3,
    runId: "paseo-run-any",
    lines: ["\u001b[31mno login\u001b[0m"],
    log: { path: "/tmp/type-login.log", host: "Second box" },
  };
  expect(await ctx.client.addAgentRunResult(run)).toBe(true);
  expect(await clientB.addAgentRunResult(run)).toBe(false);
  // The chat's own command goes by its number, and a stopped run has no code.
  expect(
    await clientB.addAgentRunResult({
      agentId,
      command: "echo hi",
      runId: "paseo-run-stopped",
      lines: [],
    }),
  ).toBe(true);

  const shown = await waitOnB(agentId, (snapshot) => (snapshot.runResults?.length ?? 0) === 2);
  expect(shown.runResults).toMatchObject([
    { id: "paseo-run-any", label: "type-login shop", command, exitCode: 3, lines: ["no login"] },
    { id: "paseo-run-stopped", label: "C1", stopped: true },
  ]);
  expect(shown.runResults?.[1]).not.toHaveProperty("command");
  expect(await userMessages(agentId)).toEqual(before);

  await clientB.sendMessage(agentId, "");
  await waitOnB(agentId, (snapshot) => !snapshot.runResults);
  await ctx.client.waitForFinish(agentId, 10000);
  expect(splitTodoRunResults((await userMessages(agentId)).at(-1)!)).toEqual({
    text: "",
    runs: [
      {
        label: "type-login shop",
        command,
        exitCode: 3,
        lines: ["no login"],
        log: { path: "/tmp/type-login.log", host: "Second box" },
      },
      { label: "C1", exitCode: null, lines: [] },
    ],
  });

  // Another device pressed Send on the same chip a moment later: no empty message.
  await expect(ctx.client.sendMessage(agentId, "")).rejects.toThrow("Nothing to send");
  expect(await userMessages(agentId)).toHaveLength(before.length + 1);
});

test("a message that did not go gives its results back to every device", async () => {
  const { agentId } = await chatWithCommandTodo();
  const run = { agentId, command: "make build", exitCode: 0, runId: "paseo-run-back", lines: [] };
  await ctx.client.addAgentRunResult(run);
  await waitOnB(agentId, (snapshot) => snapshot.runResults?.length === 1);

  await expect(ctx.client.sendMessage(agentId, "", { sessionMode: "broken" })).rejects.toThrow(
    'Invalid mode "broken"',
  );
  const back = (await clientB.fetchAgent(agentId))?.agent.runResults;
  expect(back?.map((result) => result.id)).toEqual(["paseo-run-back"]);

  await ctx.client.sendMessage(agentId, "");
  await ctx.client.waitForFinish(agentId, 10000);
  expect((await userMessages(agentId)).at(-1)).toBe(
    "ran this command, exit 0:\n```bash\nmake build\n```",
  );
});

const MOVED = { text: "respond with exactly: moved", messageId: "switch-with-chips" };

test.each<[string, (agentId: string) => Promise<unknown>]>([
  [
    "at once",
    async (agentId) => {
      await ctx.client.switchAgentProvider(agentId, { provider: "claude" });
      await ctx.client.sendMessage(agentId, MOVED.text, { messageId: MOVED.messageId });
    },
  ],
  [
    "from the queue",
    (agentId) =>
      ctx.client.sendMessage(agentId, MOVED.text, {
        messageId: MOVED.messageId,
        activeTurnBehavior: "queue",
        providerSwitch: { provider: "claude" },
      }),
  ],
  [
    "at once by an older app",
    (agentId) =>
      ctx.client.switchAgentProviderAndSendLegacy(agentId, { provider: "claude", ...MOVED }),
  ],
  [
    "from the queue by an older app",
    (agentId) =>
      ctx.client.switchAgentProviderAndSendLegacy(agentId, {
        provider: "claude",
        ...MOVED,
        activeTurnBehavior: "queue",
      }),
  ],
])("a message that switches the provider %s carries every waiting result", async (_name, send) => {
  const { agentId } = await chatWithCommandTodo();
  const run = { agentId, command: "make", exitCode: 2, runId: "paseo-run-switch", lines: ["no"] };
  await ctx.client.addAgentRunResult(run);
  await waitOnB(agentId, (snapshot) => snapshot.runResults?.length === 1);

  await send(agentId);
  await waitOnB(agentId, (snapshot) => snapshot.provider === "claude" && !snapshot.runResults);
  await ctx.client.waitForFinish(agentId, 10000);
  expect(splitTodoRunResults((await userMessages(agentId)).at(-1)!)).toEqual({
    text: "respond with exactly: moved",
    runs: [{ label: "make", command: "make", exitCode: 2, lines: ["no"] }],
  });
});

test("a switch that did not go gives its results back", async () => {
  const { agentId } = await chatWithCommandTodo();
  await ctx.client.addAgentRunResult({
    agentId,
    command: "make",
    exitCode: 0,
    runId: "paseo-run-no-switch",
    lines: [],
  });
  await expect(
    ctx.client.switchAgentProviderAndSendLegacy(agentId, {
      provider: "no-such-provider",
      text: "move",
      messageId: "switch-refused",
    }),
  ).rejects.toThrow();
  const back = (await clientB.fetchAgent(agentId))?.agent.runResults;
  expect(back?.map((result) => result.id)).toEqual(["paseo-run-no-switch"]);
});

test("a queued message taken back to edit puts its results back as chips; a cancelled one does not", async () => {
  const agent = await ctx.client.createAgent({ provider: "codex", cwd, title: "Queued chips" });
  const agentId = agent.id;
  const release = Promise.withResolvers<void>();
  turnGate = release.promise;
  try {
    await ctx.client.sendMessage(agentId, "work on this");
    const queueWith = async (runId: string, messageId: string) => {
      await ctx.client.addAgentRunResult({ agentId, command: "make", runId, lines: ["half"] });
      await ctx.client.sendMessage(agentId, "look", { messageId, activeTurnBehavior: "queue" });
      expect((await ctx.client.fetchAgent(agentId))?.agent.runResults).toBeUndefined();
    };

    await queueWith("paseo-run-cancelled", "queued-cancelled");
    const cancelled = await ctx.client.withdrawAgentQueueItem(agentId, "queued-cancelled");
    expect(cancelled).toMatchObject({ item: { text: expect.stringContaining("ran this") } });
    expect((await ctx.client.fetchAgent(agentId))?.agent.runResults).toBeUndefined();

    await queueWith("paseo-run-edited", "queued-edited");
    const edited = await ctx.client.withdrawAgentQueueItem(agentId, "queued-edited", {
      restoreRunResults: true,
    });
    expect(edited).toMatchObject({ withdrawn: true, item: { text: "look" } });
    expect((await clientB.fetchAgent(agentId))?.agent.runResults).toMatchObject([
      { label: "make", command: "make", stopped: true, lines: ["half"] },
    ]);
  } finally {
    release.resolve();
  }
});

test("a skipped command leaves every device, tells the chat why, and stays away", async () => {
  const { agentId, todo } = await chatWithCommandTodo();
  const reason = "you pick option 1";
  expect(await ctx.client.skipAgentTodo({ agentId, todoId: todo.id, reason })).toBe(true);
  await waitOnB(agentId, (snapshot) => !snapshot.ownerTodos);
  expect(await clientB.skipAgentTodo({ agentId, todoId: todo.id })).toBe(false);
  await ctx.client.waitForFinish(agentId, 10000);
  expect((await userMessages(agentId)).at(-1)).toBe("skipped C1: you pick option 1");

  // A later reply lists the same words again, and then a new item.
  await ctx.client.sendMessage(agentId, "respond with exactly: Left to do: **You:** Run C1.");
  await ctx.client.waitForFinish(agentId, 10000);
  expect((await ctx.client.fetchAgent(agentId))?.agent.ownerTodos).toBeUndefined();
  await ctx.client.sendMessage(agentId, "respond with exactly: Left to do: **You:** run C1 twice");
  await ctx.client.waitForFinish(agentId, 10000);
  const after = await waitOnB(agentId, (snapshot) => Boolean(snapshot.ownerTodos));
  expect(await clientB.skipAgentTodo({ agentId, todoId: after.ownerTodos![0]!.id })).toBe(true);
  await ctx.client.waitForFinish(agentId, 10000);
  expect((await userMessages(agentId)).at(-1)).toBe("skipped C1, no reason given");
});

test("the next message from any device carries every waiting result and clears them", async () => {
  const { agentId, todo } = await chatWithCommandTodo();
  await ctx.client.reportAgentTodoRun({
    agentId,
    todoId: todo.id,
    label: "C1",
    exitCode: 1,
    runId: "paseo-run-a",
    output: { lines: ["first try failed"] },
  });
  // A clean rerun still ticks the to-do off.
  const clean = await ctx.client.reportAgentTodoRun({
    agentId,
    todoId: todo.id,
    label: "C1",
    exitCode: 0,
    runId: "paseo-run-b",
    output: { lines: ["ok"], log: { path: "/tmp/C1.log", host: "omen" } },
  });
  expect(clean.ticked).toBe(true);
  await waitOnB(agentId, (snapshot) => (snapshot.runResults?.length ?? 0) === 2);

  await clientB.sendMessage(agentId, "respond with exactly: thanks");
  await ctx.client.waitForFinish(agentId, 10000);

  const sent = (await userMessages(agentId)).at(-1)!;
  expect(splitTodoRunResults(sent)).toEqual({
    text: "respond with exactly: thanks",
    runs: [
      { label: "C1", exitCode: 1, lines: ["first try failed"] },
      { label: "C1", exitCode: 0, lines: ["ok"], log: { path: "/tmp/C1.log", host: "omen" } },
    ],
  });
  const after = await waitOnB(agentId, (snapshot) => !snapshot.runResults);
  expect(after.ownerTodos ?? []).toEqual([]);
  const fetched = await ctx.client.fetchAgent(agentId);
  expect(fetched?.agent.runResults).toBeUndefined();

  // The message after that goes alone.
  await ctx.client.sendMessage(agentId, "respond with exactly: again");
  await ctx.client.waitForFinish(agentId, 10000);
  expect((await userMessages(agentId)).at(-1)).toBe("respond with exactly: again");
});

test("a picture sent with waiting results leaves both readable in the chat", async () => {
  const { agentId, todo } = await chatWithCommandTodo();
  await ctx.client.reportAgentTodoRun({
    agentId,
    todoId: todo.id,
    label: "C1",
    exitCode: 0,
    runId: "paseo-run-picture",
    output: { lines: ["hi"] },
  });

  await ctx.client.sendMessage(agentId, "look at [Image #1]", {
    images: [{ data: ONE_PIXEL_PNG, mimeType: "image/png" }],
    attachmentRefs: [{ label: "Image #1", imageIndex: 0 }],
  });
  await ctx.client.waitForFinish(agentId, 10000);

  const sent = splitTodoRunResults((await userMessages(agentId)).at(-1)!);
  expect(sent.text).toBe("look at [Image #1]");
  expect(sent.runs).toEqual([{ label: "C1", exitCode: 0, lines: ["hi"] }]);
});
