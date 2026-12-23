import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import path from "node:path";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createHostChannelTransport } from "@getpaseo/client/node";
import { afterEach, expect, test } from "vitest";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const BYTES_PER_SECOND = 100 * 1024;
const ONE_WAY_MS = 500;
// Enough to outgrow the kernel's buffers, over enough reads that one chunk of each is a backlog.
const FILES = ["1.bin", "2.bin", "3.bin", "4.bin", "5.bin", "6.bin", "7.bin", "8.bin"];
const FILE_BYTES = 1024 * 1024;

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

/**
 * A TCP proxy to the daemon as slow as a home uplink with a download on it. It stops reading
 * while its link is full, so the backlog sits in the kernel's buffers, where no daemon sees it.
 */
async function slowProxy(targetPort: number): Promise<number> {
  const sockets = new Set<Socket>();
  const carry = (from: Socket, to: Socket, bytesPerSecond: number) => {
    from.on("data", (chunk) => {
      from.pause();
      setTimeout(
        () => {
          from.resume();
          setTimeout(() => {
            if (!to.destroyed) to.write(chunk);
          }, ONE_WAY_MS);
        },
        (chunk.byteLength / bytesPerSecond) * 1000,
      );
    });
  };
  const server = createServer((client) => {
    const daemon = connect(targetPort, "127.0.0.1");
    for (const socket of [client, daemon]) {
      sockets.add(socket);
      socket.on("error", () => {});
    }
    client.on("close", () => daemon.destroy());
    daemon.on("close", () => client.destroy());
    carry(daemon, client, BYTES_PER_SECOND);
    carry(client, daemon, BYTES_PER_SECOND);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

async function startDaemon(): Promise<TestPaseoDaemon> {
  const daemon = await createTestPaseoDaemon();
  cleanup.push(() => daemon.close());
  return daemon;
}

async function connectClient(
  options: Pick<ConstructorParameters<typeof DaemonClient>[0], "url" | "clientId"> &
    Partial<ConstructorParameters<typeof DaemonClient>[0]>,
): Promise<DaemonClient> {
  const client = new DaemonClient({ reconnect: { enabled: false }, ...options });
  cleanup.push(() => client.close());
  await client.connect();
  return client;
}

/** The app on another machine's chat: its own daemon is near, the chat's daemon is not. */
async function connectThroughNearbyDaemon(farPort: number): Promise<DaemonClient> {
  const nearby = await startDaemon();
  const origin = await connectClient({
    url: `ws://127.0.0.1:${nearby.port}/ws`,
    clientId: "slow-link-origin",
  });
  await origin.addHost({ connection: `127.0.0.1:${farPort}`, label: "Far" });
  await expect
    .poll(async () => (await origin.listHosts()).hosts[0]?.status, { timeout: 30_000 })
    .toBe("online");
  const serverId = (await origin.listHosts()).hosts[0]!.serverId!;
  return connectClient({
    url: "ws://routed-host/ws",
    clientId: "slow-link-routed",
    transportFactory: createHostChannelTransport(origin, serverId, "slow-link-scope", null),
  });
}

test.each([
  {
    path: "a direct connection",
    connect: (port: number) =>
      connectClient({ url: `ws://127.0.0.1:${port}/ws`, clientId: "slow-link-direct" }),
  },
  { path: "a nearby daemon", connect: connectThroughNearbyDaemon },
])(
  "the open chat's reply passes the files being read on a slow link through $path",
  async ({ connect: connectTo }) => {
    const far = await startDaemon();
    for (const file of FILES)
      await writeFile(path.join(far.workDir, file), randomBytes(FILE_BYTES));
    const setup = await connectClient({
      url: `ws://127.0.0.1:${far.port}/ws`,
      clientId: "slow-link-setup",
    });
    const agent = await setup.createAgent({ provider: "claude", cwd: far.workDir });

    const client = await connectTo(await slowProxy(far.port));
    let fileBytes = 0;
    const filesStarted = Promise.withResolvers<void>();
    for (const file of FILES) {
      const sink = {
        write: (chunk: Uint8Array) => {
          fileBytes += chunk.byteLength;
          filesStarted.resolve();
        },
      };
      void client.readFileToSink(far.workDir, file, sink, { timeout: 300_000 }).catch(() => {});
    }
    await filesStarted.promise;

    await far.daemon.agentManager.appendTimelineItem(agent.id, {
      type: "assistant_message",
      text: "the reply",
    });
    const fileBytesBefore = fileBytes;
    const history = await client.fetchAgentTimeline(agent.id, {
      direction: "tail",
      limit: 40,
      timeout: 300_000,
    });

    expect(history.entries.map(({ item }) => item)).toContainEqual(
      expect.objectContaining({ type: "assistant_message", text: "the reply" }),
    );
    // At this link's speed 512 KB is five seconds. Without the background lane the reply waits for
    // every file byte already handed to the kernel or the host link, which is megabytes.
    expect(fileBytes - fileBytesBefore).toBeLessThanOrEqual(512 * 1024);
  },
  120_000,
);
