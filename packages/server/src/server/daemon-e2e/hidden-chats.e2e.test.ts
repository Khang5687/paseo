import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";

// Fork (docs/hidden-chats.md): an agent's `paseo` CLI (client type "cli") never sees a hidden
// chat; the owner's app (client type "browser" or "mobile") sees and changes it.

let ctx: DaemonTestContext;
let owner: DaemonClient;
let cwd: string;

beforeEach(async () => {
  ctx = await createDaemonTestContext();
  owner = new DaemonClient({ url: `ws://127.0.0.1:${ctx.daemon.port}/ws`, clientType: "browser" });
  await owner.connect();
  cwd = await mkdtemp(join(tmpdir(), "hidden-chats-e2e-"));
});

afterEach(async () => {
  await owner.close();
  await ctx.cleanup();
  await rm(cwd, { recursive: true, force: true });
}, 60_000);

const listedIds = async (client: DaemonClient) =>
  (await client.fetchAgents()).entries.map((entry) => entry.agent.id);

test("an agent's CLI cannot list, fetch or change a hidden chat; the owner can", async () => {
  const visible = await owner.createAgent({ provider: "codex", cwd, title: "Visible" });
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

test("a CLI that starts a hidden chat gets its answer, then loses sight of it", async () => {
  const created = await ctx.client.createAgent({
    provider: "codex",
    cwd,
    title: "Hidden from the start",
    hiddenFromAgents: true,
  });
  expect(created.hiddenFromAgents).toBe(true);
  expect(await listedIds(ctx.client)).toEqual([]);
});
