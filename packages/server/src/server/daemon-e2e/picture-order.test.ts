import photon from "@silvia-odwyer/photon-node";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";

let ctx: DaemonTestContext;
let cwd: string;
/** What reached the provider, in the order it came. */
let events: string[];
/** A turn runs until it is stopped. */
let turn: PromiseWithResolvers<void>;

beforeEach(async () => {
  cwd = createTempDirSync("picture-order-");
  events = [];
  turn = Promise.withResolvers();
  const agentClients = createTestAgentClients({
    onStartTurn: (prompt) => {
      turn = Promise.withResolvers();
      const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      events.push(`message ${/say \w+/.exec(text)?.[0]}`);
    },
    beforeTurnComplete: () => turn.promise,
    onInterrupt: () => {
      events.push("stop");
      turn.resolve();
    },
  });
  const claude = agentClients.claude!;
  const createSession = claude.createSession.bind(claude);
  claude.createSession = async (...args) => {
    const session = await createSession(...args);
    session.setModel = async (model) => void events.push(`model ${model}`);
    return session;
  };
  ctx = await createDaemonTestContext({ agentClients });
});

afterEach(async () => {
  turn.resolve();
  await ctx.cleanup();
  removeTempDirSync(cwd);
});

function bigPicture(): { data: string; mimeType: string } {
  const raster = new photon.PhotonImage(new Uint8Array(4000 * 3000 * 4), 4000, 3000);
  try {
    return { data: Buffer.from(raster.get_bytes()).toString("base64"), mimeType: "image/png" };
  } finally {
    raster.free();
  }
}

test("a Stop pressed right after a big picture stops that message", async () => {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });

  const sent = ctx.client.sendMessage(id, "say picture", { images: [bigPicture()] });
  const stopped = ctx.client.cancelAgent(id);
  await Promise.all([sent, stopped]);

  expect(events).toEqual(["message say picture", "stop"]);
  const settled = await ctx.client.waitForAgentUpsert(id, (agent) => agent.status !== "running");
  expect(settled.status).toBe("idle");
});

test("a model picked after a big picture applies to the next message only", async () => {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });

  const picture = ctx.client.sendMessage(id, "say picture", { images: [bigPicture()] });
  const model = ctx.client.setAgentModel(id, "other");
  const text = ctx.client.sendMessage(id, "say text");
  await Promise.all([picture, model, text]);

  expect(events).toEqual(["message say picture", "model other", "stop", "message say text"]);
});

test("a chat archived right after a big picture stays archived", async () => {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });

  const sent = ctx.client.sendMessage(id, "say picture", { images: [bigPicture()] });
  const archived = ctx.client.archiveAgent(id);
  await Promise.allSettled([sent, archived]);

  const result = await ctx.client.fetchAgent({ agentId: id });
  expect(result?.agent.archivedAt).toEqual(expect.any(String));
});

test("a workspace archived right after a big picture takes its chat with it", async () => {
  const { workspace } = await ctx.client.createWorkspace({
    source: { kind: "directory", path: cwd },
  });
  const { id } = await ctx.client.createAgent({
    provider: "claude",
    cwd,
    workspaceId: workspace!.id,
  });

  const sent = ctx.client.sendMessage(id, "say picture", { images: [bigPicture()] });
  const archived = ctx.client.archiveWorkspace(workspace!.id, undefined, { force: true });
  await Promise.allSettled([sent, archived]);

  const result = await ctx.client.fetchAgent({ agentId: id });
  expect(result?.agent.archivedAt).toEqual(expect.any(String));
});

test("a big picture does not hold another chat", async () => {
  const [first, second] = await Promise.all([
    ctx.client.createAgent({ provider: "claude", cwd }),
    ctx.client.createAgent({ provider: "claude", cwd }),
  ]);

  const picture = ctx.client.sendMessage(first.id, "say picture", { images: [bigPicture()] });
  await ctx.client.sendMessage(second.id, "say text");
  await picture;

  expect(events).toEqual(["message say text", "message say picture"]);
});

test("a picture that cannot be read fails its message and lets the next one through", async () => {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });
  const header = Buffer.alloc(536, 0xa5);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(4864, 16);
  header.writeUInt32BE(2524, 20);
  const images = [{ data: header.toString("base64"), mimeType: "image/png" }];

  const failed = expect(ctx.client.sendMessage(id, "say picture", { images })).rejects.toThrow(
    "Could not process a 4864x2524 image/png attachment",
  );
  await ctx.client.sendMessage(id, "say text");
  await failed;

  expect(events).toEqual(["message say text"]);
});

test("a chat paused right after a big picture stays paused", async () => {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });

  const sent = ctx.client.sendMessage(id, "say picture", { images: [bigPicture()] });
  const paused = ctx.client.setAgentPaused(id, true);
  await Promise.all([sent, paused]);

  const result = await ctx.client.fetchAgent({ agentId: id });
  expect(result?.agent.pausedAt).toEqual(expect.any(String));
});

/** A chat whose turn runs, and a picture on its way into the queue. */
async function queuePicture(): Promise<{ id: string; queued: Promise<unknown> }> {
  const { id } = await ctx.client.createAgent({ provider: "claude", cwd });
  await ctx.client.sendMessage(id, "say text");
  const queued = ctx.client.sendMessage(id, "say picture", {
    images: [bigPicture()],
    activeTurnBehavior: "queue",
  });
  return { id, queued };
}

test("clearing the queue takes the big picture sent just before", async () => {
  const { id, queued } = await queuePicture();

  const cleared = ctx.client.clearAgentQueue(id);
  await queued;

  expect(await cleared).toBe(1);
});

test("a queue paused right after a big picture keeps it", async () => {
  const { id, queued } = await queuePicture();

  const paused = ctx.client.setAgentQueuePaused(id, true);
  await queued;

  expect(await paused).toBe(true);
});
