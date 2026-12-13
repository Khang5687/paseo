import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createHostClient } from "@getpaseo/client/node";
import type { DaemonClient } from "@getpaseo/client";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../../test-utils/paseo-daemon.js";

const cleanup: (() => Promise<unknown>)[] = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function daemon(
  options: Parameters<typeof createTestPaseoDaemon>[0] = {},
): Promise<TestPaseoDaemon> {
  const instance = await createTestPaseoDaemon(options);
  cleanup.push(() => instance.close());
  return instance;
}

async function connect(instance: TestPaseoDaemon): Promise<DaemonClient> {
  const client = createHostClient(`127.0.0.1:${instance.port}`, {
    clientId: crypto.randomUUID(),
    reconnect: { enabled: false },
  });
  await client.connect();
  cleanup.push(() => client.close());
  return client;
}

test(
  "a host's chats stay searchable on its copy target while it is down",
  { timeout: 90000 },
  async () => {
    const workspace = await realpath(await mkdtemp(path.join(tmpdir(), "paseo-search-copies-")));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));

    const omen = await daemon();
    const mac = await daemon({ agentClients: createTestAgentClients() });
    const macClient = await connect(mac);
    const omenClient = await connect(omen);
    const macServerId = mac.daemon.getServerId();

    expect(omenClient.getLastServerInfoMessage()?.features?.messageSearchCopies).toBe(true);
    await macClient.addHost({ connection: `127.0.0.1:${omen.port}` });
    await expect
      .poll(async () => (await macClient.listHosts()).hosts[0]?.status, { timeout: 15000 })
      .toBe("online");
    await macClient.updateFileCopySettings({ targetServerId: omen.daemon.getServerId() });

    const agent = await macClient.createAgent({
      provider: "claude",
      cwd: workspace,
      title: "Desk chat",
      modeId: "bypassPermissions",
    });
    await macClient.sendMessage(agent.id, "open the libredesk ticket");
    await macClient.waitForFinish(agent.id, 15000);

    const copied = async () =>
      (
        await omenClient.searchAgentMessages({ query: "desk", sourceServerId: macServerId })
      ).results.map((result) => [result.agentId, result.title]);
    await expect
      .poll(copied, { timeout: 45000, interval: 1000 })
      .toEqual([[agent.id, "Desk chat"]]);
    // The copy is only found when asked for; the target's own search never shows it.
    expect((await omenClient.searchAgentMessages({ query: "desk" })).results).toEqual([]);

    await mac.close();
    expect(await copied()).toEqual([[agent.id, "Desk chat"]]);

    // Only a connected host can write a copy, under its own serverId.
    await expect(omenClient.getMessageCopyState()).rejects.toThrow(/connected host/);
  },
);
