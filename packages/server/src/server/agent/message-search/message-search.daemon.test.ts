import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { expect, test } from "vitest";
import { createDaemonTestContext } from "../../test-utils/daemon-test-context.js";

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

    const inChat = await ctx.client.searchAgentTimeline({ agentId: agent.id, query: "desk" });
    expect(inChat).toMatchObject({
      epoch: timeline.epoch,
      locations: [{ seq: result.hit.seq, role: "user", count: 1 }],
      nextCursor: null,
    });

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
