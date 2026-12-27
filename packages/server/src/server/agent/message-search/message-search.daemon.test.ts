import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { expect, onTestFinished, test, vi } from "vitest";
import { createDaemonTestContext } from "../../test-utils/daemon-test-context.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { MessageSearch } from "./index.js";

test("searches every chat on the host over the WebSocket API", async () => {
  const ctx = await createDaemonTestContext();
  const cwd = await createTempDir("message-search-", { cleanup: "manual" });
  try {
    expect(ctx.client.getLastServerInfoMessage()?.features?.messageSearch).toBe(true);
    const agent = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      title: "Desk chat",
    });
    await ctx.client.sendMessage(agent.id, "open the libredesk ticket");
    await ctx.client.waitForFinish(agent.id, 15000);

    const page = await ctx.client.searchAgentMessages({ query: "desk" });
    const [result] = page.results;
    expect(result).toMatchObject({
      agentId: agent.id,
      archivedAt: null,
      moreCount: 0,
    });
    expect(result.hit.role).toBe("user");
    expect(
      result.hit.ranges.map((range) => result.hit.snippet.slice(range.start, range.end)),
    ).toEqual(["desk"]);
    const timeline = await ctx.client.fetchAgentTimeline(agent.id);
    expect(result.hit.epoch).toBe(timeline.epoch);

    const everyRow = vi.spyOn(ctx.daemon.daemon.agentManager, "getTimelineRows");
    const inChat = await ctx.client.searchAgentTimeline({ agentId: agent.id, query: "desk" });
    expect(inChat).toMatchObject({
      epoch: timeline.epoch,
      locations: [{ seq: result.hit.seq, role: "user", count: 1 }],
      nextCursor: null,
    });
    // Answered from the index. Reading the whole chat gives the same answer, only slower.
    expect(everyRow).not.toHaveBeenCalled();

    await ctx.daemon.daemon.agentManager.archiveAgent(agent.id);
    const hidden = await ctx.client.searchAgentMessages({
      query: "desk",
      filter: { archived: "hide" },
    });
    expect(hidden.results).toEqual([]);
    const archived = await ctx.client.searchAgentMessages({ query: "desk" });
    expect(archived.results.map((found) => found.agentId)).toEqual([agent.id]);
    expect(archived.results[0].archivedAt).not.toBeNull();
  } finally {
    await ctx.cleanup();
    await removeTempDir(cwd);
  }
});

test("finds in one chat on a host whose index did not open, and does not promise the index", async () => {
  const open = vi.spyOn(MessageSearch, "open").mockResolvedValue(null);
  onTestFinished(() => open.mockRestore());
  const ctx = await createDaemonTestContext();
  const cwd = await createTempDir("message-search-", { cleanup: "manual" });
  try {
    const features = ctx.client.getLastServerInfoMessage()?.features;
    expect(features).toMatchObject({ daemonStatusRpc: true });
    expect(features).not.toHaveProperty("messageSearch");
    expect(features).not.toHaveProperty("messageSearchCopies");
    expect(features).not.toHaveProperty("timelineSearchAnyAccent");

    const agent = await ctx.client.createAgent({ provider: "codex", cwd, title: "Desk chat" });
    await ctx.client.sendMessage(agent.id, "open the libredesk ticket");
    await ctx.client.waitForFinish(agent.id, 15000);
    const timeline = await ctx.client.fetchAgentTimeline(agent.id);
    expect(
      await ctx.client.searchAgentTimeline({ agentId: agent.id, query: "desk" }),
    ).toMatchObject({
      epoch: timeline.epoch,
      locations: [{ role: "user", count: 1 }],
      nextCursor: null,
      error: null,
    });
  } finally {
    await ctx.cleanup();
    await removeTempDir(cwd);
  }
});

test("finds in an old chat right after a daemon start, before anything read its history", async () => {
  const root = await createTempDir("message-search-home-", { cleanup: "manual" });
  const cwd = await createTempDir("message-search-", { cleanup: "manual" });
  try {
    const before = await createDaemonTestContext({ paseoHomeRoot: root, cleanup: false });
    const agent = await before.client.createAgent({ provider: "codex", cwd, title: "Old chat" });
    await before.client.sendMessage(agent.id, "hello");
    await before.client.waitForFinish(agent.id, 15000);
    await before.cleanup();
    // As a chat from before the timeline kept history: only its provider has it.
    const database = new DatabaseSync(path.join(root, ".paseo", "paseo.db"));
    database.prepare("DELETE FROM timeline_scopes WHERE agent_id = ?").run(agent.id);
    database.close();

    const after = await createDaemonTestContext({
      paseoHomeRoot: root,
      cleanup: false,
      messageSearchBackfill: false,
      agentClients: createTestAgentClients({
        historyEvents: [
          {
            type: "timeline",
            provider: "codex",
            item: { type: "user_message", text: "open the libredesk ticket", messageId: "m1" },
          },
        ],
      }),
    });
    try {
      expect(
        await after.client.searchAgentTimeline({ agentId: agent.id, query: "desk" }),
      ).toMatchObject({ locations: [{ role: "user", count: 1 }], nextCursor: null, error: null });
    } finally {
      await after.cleanup();
    }
  } finally {
    await removeTempDir(root);
    await removeTempDir(cwd);
  }
});
