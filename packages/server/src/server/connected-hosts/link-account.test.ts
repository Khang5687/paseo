import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { assert as assertProperty, asyncProperty, subarray } from "fast-check";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createMemoryDeviceKeyStore, generateDeviceKeypair } from "@getpaseo/client";
import { createHostChannelTransport, createHostClient } from "@getpaseo/client/node";
import { DaemonClient, type DaemonClientConfig } from "@getpaseo/client/internal/daemon-client";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { ConnectionOfferSchema } from "@getpaseo/protocol/connection-offer";
import { DAEMON_PERMISSIONS, type DaemonPermission } from "@getpaseo/protocol/messages";
import type { PluginAccount, PluginCallOrigin } from "@getpaseo/plugin/server";
import { afterEach, expect, test } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { resolveDaemonVersion } from "../daemon-version.js";
import { generateLocalPairingOffer } from "../pairing-offer.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const VERSION = resolveDaemonVersion(import.meta.url);
const PLUGIN_ID = "who-is-calling";
const DEVICE_CAPABILITIES = {
  [CLIENT_CAPS.deviceAuth]: true,
  [CLIENT_CAPS.evolvableHelloRejection]: true,
};
type ClientOptions = Partial<Omit<DaemonClientConfig, "url" | "transportFactory">>;

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

async function daemon(options: Parameters<typeof createTestPaseoDaemon>[0] = {}) {
  const instance = await createTestPaseoDaemon({
    agentClients: createTestAgentClients(),
    ...options,
  });
  cleanup.push(() => instance.close());
  return instance;
}

async function connected(client: DaemonClient): Promise<DaemonClient> {
  cleanup.push(() => client.close());
  await client.connect();
  return client;
}

function clientOf(connection: string, options: ClientOptions = {}): Promise<DaemonClient> {
  return connected(
    createHostClient(connection, {
      clientId: crypto.randomUUID(),
      reconnect: { enabled: false },
      capabilities: DEVICE_CAPABILITIES,
      ...options,
    }),
  );
}

/** A session over a link its own client opened, with no other daemon in between. */
function channelOf(
  link: DaemonClient,
  options: ClientOptions = {},
  serverId = link.getLastServerInfoMessage()!.serverId,
): Promise<DaemonClient> {
  return connected(
    new DaemonClient({
      url: "ws://channel/ws",
      clientId: crypto.randomUUID(),
      reconnect: { enabled: false },
      transportFactory: createHostChannelTransport(link, serverId, crypto.randomUUID(), null, true),
      ...options,
    }),
  );
}

/** `channelOf` with the hello host A sends for a route that `openedBy` opened there. */
function channelOpenedBy(link: DaemonClient, onHost: string, openedBy: string) {
  const serverId = link.getLastServerInfoMessage()!.serverId;
  const open = createHostChannelTransport(link, serverId, crypto.randomUUID(), null, true);
  return connected(
    new DaemonClient({
      url: "ws://channel/ws",
      clientId: crypto.randomUUID(),
      reconnect: { enabled: false },
      transportFactory: (options) => {
        const transport = open(options);
        return {
          ...transport,
          send: (data) => {
            const frame = typeof data === "string" ? JSON.parse(data) : null;
            if (frame?.type !== "hello") return transport.send(data);
            const producer = { serverId: onHost, sourceId: openedBy };
            return transport.send(JSON.stringify({ ...frame, routed: true, producer }));
          },
        };
      },
    }),
  );
}

/** What the app on host A opens to use host B, the way its host runtime does. */
async function routeOf(app: DaemonClient, serverId: string): Promise<DaemonClient> {
  await expect
    .poll(
      async () => (await app.listHosts()).hosts.find((host) => host.serverId === serverId)?.status,
      { timeout: 15_000 },
    )
    .toBe("online");
  return connected(
    new DaemonClient({
      url: "ws://route/ws",
      clientId: crypto.randomUUID(),
      reconnect: { enabled: false },
      transportFactory: createHostChannelTransport(app, serverId, crypto.randomUUID(), null),
    }),
  );
}

/** The relay, without its limits: it pairs a client's socket with the one the daemon opens for it. */
async function relayServer(): Promise<string> {
  const relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  let control: WebSocket | null = null;
  const waiting = new Map<string, { client: WebSocket; early: [Buffer, boolean][] }>();
  relay.on("connection", (socket, request) => {
    const query = new URL(request.url!, "http://relay.test").searchParams;
    const connectionId = query.get("connectionId");
    if (query.get("role") === "client") {
      const id = connectionId ?? crypto.randomUUID();
      const entry = { client: socket, early: [] as [Buffer, boolean][] };
      waiting.set(id, entry);
      socket.on("message", (data: Buffer, binary) => entry.early.push([data, binary]));
      control?.send(JSON.stringify({ type: "connected", connectionId: id }));
      return;
    }
    if (!connectionId) {
      control = socket;
      socket.send(JSON.stringify({ type: "sync", connectionIds: [...waiting.keys()] }));
      return;
    }
    const entry = waiting.get(connectionId);
    if (!entry) return socket.close();
    waiting.delete(connectionId);
    const { client, early } = entry;
    client.removeAllListeners("message");
    for (const [data, binary] of early) socket.send(data, { binary });
    client.on("message", (data, binary) => socket.send(data, { binary }));
    socket.on("message", (data, binary) => client.send(data, { binary }));
    client.on("close", () => socket.close());
    socket.on("close", () => client.close());
  });
  cleanup.push(async () => {
    for (const socket of relay.clients) socket.terminate();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
  });
  return `127.0.0.1:${(relay.address() as AddressInfo).port}`;
}

async function installPlugin(client: DaemonClient, root: string, id: string, source: string) {
  const directory = join(root, `plugin-${id}`);
  await mkdir(directory);
  await writeFile(
    join(directory, "paseo-plugin.json"),
    JSON.stringify({ id, requirements: { paseo: `>=${VERSION}` } }),
  );
  await writeFile(join(directory, "index.server.ts"), source);
  await client.patchDaemonConfig({ pluginsEnabled: true });
  await client.installDirectoryPlugin(directory);
}

/** Host B, reachable over TCP, its owner's socket and a relay, with a plugin that says who calls. */
async function hostB() {
  const relayEndpoint = await relayServer();
  const b = await daemon({ relayEnabled: true, relayEndpoint, relayUseTls: false });
  const offer = await generateLocalPairingOffer({
    paseoHome: b.paseoHome,
    relayEnabled: true,
    relayEndpoint,
    relayUseTls: false,
    includeQr: false,
  });
  const { serverId, daemonPublicKeyB64 } = ConnectionOfferSchema.parse(
    JSON.parse(Buffer.from(offer.url!.split("#offer=")[1]!, "base64url").toString("utf8")),
  );
  const tcp = `127.0.0.1:${b.port}`;
  const relay = `relay://${relayEndpoint}/${serverId}?key=${encodeURIComponent(daemonPublicKeyB64)}`;

  const owner = await clientOf(tcp);
  await installPlugin(
    owner,
    b.workDir,
    PLUGIN_ID,
    `import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { existsSync, writeFileSync } from "node:fs";
const input = z.object({});
const output = z.object({ calls: z.array(z.any()) });
const who = defineRpc({ name: "who", permissions: ["daemon.read"], input, output });
const admitted = defineRpc({ name: "admitted", permissions: ["daemon.read"], input, output });
const slow = defineRpc({ name: "slow", permissions: ["daemon.read"], input: z.object({ file: z.string() }), output: z.object({}) });
const change = defineRpc({
  name: "change",
  permissions: ["daemon.read"],
  input: z.object({ label: z.string() }),
  output: z.object({ error: z.string().nullable() }),
});
export default function contribute(server) {
  const calls = [];
  server.addHook("access.admit.after", (_event, { account, origin }) => {
    calls.push({ account, origin });
  });
  for (const name of ["agent.message.before", "agent.turn.before"]) {
    server.addHook(name, (_event, { account, origin }) => {
      calls.push({ account, origin, name });
    });
  }
  // Starts, waits for the test, then reads what its caller may still read.
  server.handle(slow, async ({ file }, { paseo }) => {
    writeFileSync(file + ".started", "");
    while (!existsSync(file + ".go")) await new Promise((resolve) => setTimeout(resolve, 20));
    const result = await paseo.workspaces.list().then(
      (list) => ({ list }),
      (error) => ({ error: String(error?.message ?? error) }),
    );
    writeFileSync(file, JSON.stringify(result));
    return {};
  });
  server.handle(who, (_input, { account, origin }) => ({ calls: [{ account, origin }] }));
  server.handle(admitted, () => ({ calls }));
  server.handle(change, async ({ label }, { paseo }) => {
    try {
      await paseo.access.accounts.update("owner", { label });
      return { error: null };
    } catch (error) {
      return { error: String(error?.message ?? error) };
    }
  });
  return () => {};
}`,
  );
  return { b, owner, serverId, tcp, relay };
}

interface Call {
  /** The hook, except for an admission. */
  name?: string;
  account: PluginAccount;
  origin: PluginCallOrigin;
}

async function ask(client: DaemonClient, method: "who" | "admitted"): Promise<Call[]> {
  const output = (await client.invokePluginRpc(PLUGIN_ID, method, {})) as { calls: Call[] };
  return output.calls;
}

async function whoCalls(client: DaemonClient): Promise<Call> {
  return (await ask(client, "who"))[0]!;
}

async function invitePerson(owner: DaemonClient, tcp: string, permissions: DaemonPermission[]) {
  const invite = await owner.createAccessInvitation({
    targetKind: "new_account",
    targetLabel: "Alex",
    targetPermissions: permissions,
  });
  // One device, so every later connection signs in with the key the invitation enrolled.
  const device: ClientOptions = {
    deviceKeyStore: createMemoryDeviceKeyStore(generateDeviceKeypair()),
  };
  const client = await clientOf(tcp, { ...device, invite: invite.token });
  return { device, client, id: client.getLastServerInfoMessage()!.currentAccount!.id };
}

const sorted = (values: readonly string[] | undefined) => [...(values ?? [])].sort();

async function connectHosts(a: TestPaseoDaemon, connection: string): Promise<DaemonClient> {
  const app = await clientOf(`127.0.0.1:${a.port}`);
  await app.addHost({ connection });
  return app;
}

test("a plugin sees the same person whichever way that person came in", async () => {
  const { b, owner, serverId, tcp, relay } = await hostB();
  const alexGrants: DaemonPermission[] = ["daemon.read", "workspace.read", "workspace.write"];
  const alex = await invitePerson(owner, tcp, alexGrants);
  const a1 = await daemon();
  const a2 = await daemon();
  const throughTcp = await routeOf(await connectHosts(a1, tcp), serverId);
  const throughRelay = await routeOf(await connectHosts(a2, relay), serverId);

  const people = [
    {
      ways: [
        { client: owner, origin: { transport: "direct" } },
        { client: await clientOf(`unix://${b.ownerEndpoint}`), origin: { transport: "local_ipc" } },
        { client: await clientOf(relay), origin: { transport: "relay" } },
        {
          client: throughTcp,
          origin: {
            transport: "direct",
            via: { serverId: a1.daemon.getServerId(), openedBy: "owner" },
          },
        },
        {
          client: throughRelay,
          origin: {
            transport: "relay",
            via: { serverId: a2.daemon.getServerId(), openedBy: "owner" },
          },
        },
      ],
      account: { id: "owner", label: "Owner", service: false, metadata: {} },
      permissions: DAEMON_PERMISSIONS,
    },
    {
      ways: [
        { client: alex.client, origin: { transport: "direct" } },
        { client: await clientOf(relay, alex.device), origin: { transport: "relay" } },
        {
          client: await channelOf(await clientOf(tcp, alex.device)),
          origin: { transport: "direct", via: {} },
        },
        {
          client: await channelOf(await clientOf(relay, alex.device)),
          origin: { transport: "relay", via: {} },
        },
      ],
      account: { id: alex.id, label: "Alex", service: false, metadata: {} },
      permissions: alexGrants,
    },
  ];
  for (const { ways, account, permissions } of people) {
    for (const { client, origin } of ways) {
      const call = await whoCalls(client);
      expect({ ...call.account, permissions: sorted(call.account.permissions) }).toEqual({
        ...account,
        permissions: sorted(permissions),
      });
      expect(call.origin).toEqual({ sessionId: expect.any(String), ...origin });
      expect(client.getLastServerInfoMessage()!.currentAccount).toMatchObject({ id: account.id });
    }
  }

  const { sessions } = await owner.listConnectedClients({ includeInternal: true });
  const routed = sessions.filter((session) => session.viaSessionId);
  expect(sorted(routed.map((session) => session.accountLabel ?? "none"))).toEqual([
    "Alex",
    "Alex",
    "Owner",
    "Owner",
  ]);
}, 90_000);

test("software on the other host is not taken for the owner, and says what it is", async () => {
  const { owner, serverId, tcp } = await hostB();
  const a = await daemon();
  const app = await connectHosts(a, tcp);
  await routeOf(app, serverId);

  await installPlugin(
    app,
    a.workDir,
    "remote",
    `import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
const reach = defineRpc({ name: "reach", input: z.object({ serverId: z.string() }), output: z.object({}) });
export default function contribute(server) {
  server.handle(reach, async ({ serverId }, { paseo }) => {
    // As itself, and as the owner who calls it.
    for (const api of [server.paseo, paseo]) {
      const remote = await api.hosts.client(serverId);
      await remote.workspaces.list();
      await remote.dispose();
    }
    return {};
  });
  return () => {};
}`,
  );
  await app.invokePluginRpc("remote", "reach", { serverId });

  const mcp = new Client({ name: "agent", version: "1" });
  cleanup.push(() => mcp.close());
  await mcp.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${a.port}/_internal/mcp/agents`), {
      requestInit: ownerRequest(a.ownerEndpoint!),
    }),
  );
  const listed = await mcp.callTool({ name: "list_agents", arguments: { serverId } });
  expect(listed.isError, JSON.stringify(listed)).not.toBe(true);

  const openers = async () =>
    (await ask(owner, "admitted"))
      .flatMap(({ name, account, origin }) =>
        origin.via && !name
          ? [
              `${origin.via.openedBy} is ${account.id}, ${account.service ? "software" : "a person"}`,
            ]
          : [],
      )
      .sort();
  await expect
    .poll(openers, { timeout: 10_000 })
    .toEqual([
      "mcp is system, software",
      "owner is owner, a person",
      "plugin:remote is system, software",
      "plugin:remote is system, software",
    ]);

  // Neither has a call for a plugin's RPC, so the hello that host writes for them makes one here.
  const from = a.daemon.getServerId();
  for (const openedBy of ["plugin:remote", "mcp"]) {
    const call = await whoCalls(await channelOpenedBy(await clientOf(tcp), from, openedBy));
    expect(call.account).toMatchObject({ id: "system", service: true });
    expect(call.origin.via).toEqual({ serverId: from, openedBy });
  }
}, 90_000);

test("another person on the other host is not taken for the owner, also in a queued message", async () => {
  const { b, owner, serverId, tcp } = await hostB();
  const a = await daemon();
  const app = await connectHosts(a, tcp);
  const bob = await invitePerson(app, `127.0.0.1:${a.port}`, [...DAEMON_PERMISSIONS]);
  const route = await routeOf(bob.client, serverId);
  const via = { serverId: a.daemon.getServerId(), openedBy: bob.id };
  const call = await whoCalls(route);
  expect(call.account).toMatchObject({ id: "system", label: "System", service: true });
  expect(call.origin.via).toEqual(via);

  const { workspace } = await owner.openProject(b.workDir);
  const agent = await owner.createAgent({
    workspaceId: workspace!.id,
    config: { provider: "claude", model: "claude-test", cwd: b.workDir },
  });
  await route.sendAgentMessage(agent.id, "From Bob", { activeTurnBehavior: "queue" });
  const hooks = async () =>
    (await ask(owner, "admitted")).flatMap(({ name, account }) =>
      name ? [[name, account.id, account.service]] : [],
    );
  await expect.poll(hooks, { timeout: 10_000 }).toEqual([
    ["agent.message.before", "system", true],
    ["agent.turn.before", "system", true],
  ]);
  const { entries } = await owner.fetchAgentTimeline(agent.id);
  const messages = entries.flatMap(({ item }) => (item.type === "user_message" ? [item] : []));
  expect(messages).toMatchObject([{ text: "From Bob" }]);
  expect(messages[0]!.author).toBeUndefined();
}, 90_000);

test("a prompt sent through another host carries its writer's name", async () => {
  const { b, owner, serverId, tcp } = await hostB();
  const a = await daemon();
  const route = await routeOf(await connectHosts(a, tcp), serverId);
  const { workspace } = await owner.openProject(b.workDir);
  const agent = await owner.createAgent({
    workspaceId: workspace!.id,
    config: { provider: "claude", model: "claude-test", cwd: b.workDir },
  });
  await route.sendAgentMessage(agent.id, "Sent from the Mac");
  await expect
    .poll(
      async () =>
        (await owner.fetchAgentTimeline(agent.id)).entries.flatMap(({ item }) =>
          item.type === "user_message" ? [[item.text, item.author?.accountId]] : [],
        ),
      { timeout: 10_000 },
    )
    .toContainEqual(["Sent from the Mac", "owner"]);
}, 90_000);

test("a link gives nobody more than the link, the session and the account all allow", async () => {
  const { owner, tcp } = await hostB();
  const allPermissions = [...DAEMON_PERMISSIONS];
  const alex = await invitePerson(owner, tcp, allPermissions);
  const some = subarray(allPermissions);
  await assertProperty(
    asyncProperty(some, some, some, some, async (account, link, session, changed) => {
      const allowed = (granted: DaemonPermission[]) =>
        sorted(
          granted.filter((permission) => link.includes(permission) && session.includes(permission)),
        );
      // Reading who calls takes daemon.read, and an account cannot hold nothing.
      const grant = (permissions: DaemonPermission[]) =>
        owner.updateAccessAccount({
          accountId: alex.id,
          permissions: [...new Set<DaemonPermission>(["daemon.read", ...permissions])],
        });
      link = [...new Set<DaemonPermission>(["daemon.read", ...link])];
      session = [...new Set<DaemonPermission>(["daemon.read", ...session])];
      const accountNow = (await grant(account)).account.permissions!;

      const parent = await clientOf(tcp, { ...alex.device, sessionPermissions: link });
      const channel = await channelOf(parent, { clientId: "same", sessionPermissions: session });
      const call = await whoCalls(channel);
      expect(call.account.id).toBe(alex.id);
      expect(sorted(call.account.permissions)).toEqual(allowed(accountNow));
      expect(sorted(channel.getLastServerInfoMessage()!.permissions)).toEqual(allowed(accountNow));

      // A change ends the channel; the same client then comes back to its kept session.
      const accountAfter = (await grant(changed)).account.permissions!;
      if (sorted(accountAfter).join() !== sorted(accountNow).join())
        await expect.poll(() => channel.isConnected, { timeout: 10_000 }).toBe(false);
      const again = await channelOf(parent, { clientId: "same", sessionPermissions: session });
      expect(sorted((await whoCalls(again)).account.permissions)).toEqual(allowed(accountAfter));
      await again.close();
      await channel.close();
      await parent.close();
    }),
    { numRuns: 12 },
  );
}, 120_000);

test("a link edits no account as the account it carries, and a revoked account closes it", async () => {
  const { owner, serverId, tcp } = await hostB();
  const a = await daemon();
  const route = await routeOf(await connectHosts(a, tcp), serverId);
  await expect(route.updateAccessAccount({ label: "Renamed" })).rejects.toThrow();
  await expect(
    route.updateAccessAccount({ accountId: "owner", label: "Renamed" }),
  ).rejects.toMatchObject({ code: "permission_denied" });
  expect(await route.invokePluginRpc(PLUGIN_ID, "change", { label: "Renamed" })).toMatchObject({
    error: expect.stringContaining("Only the owner"),
  });
  expect(await owner.invokePluginRpc(PLUGIN_ID, "change", { label: "Ken" })).toEqual({
    error: null,
  });
  expect((await whoCalls(route)).account.label).toBe("Ken");

  const alex = await invitePerson(owner, tcp, ["daemon.read", "workspace.read"]);
  const link = await clientOf(tcp, alex.device);
  const channel = await channelOf(link);
  await owner.revokeAccessAccount(alex.id);
  await expect.poll(() => channel.isConnected, { timeout: 10_000 }).toBe(false);
  // The link may be closed by now too, and then no longer knows which host it led to.
  await expect(channelOf(link, {}, serverId)).rejects.toThrow();
  // A removed sign-in counts as none. This host asks nobody for one, and Alex's account stays gone.
  const again = await clientOf(tcp, alex.device);
  expect(again.getLastServerInfoMessage()!.currentAccount!.id).toBe("owner");
}, 90_000);

test("a link limited to one folder opens no session outside it", async () => {
  const { b, owner, tcp } = await hostB();
  const outside = await owner.openProject(b.workDir);
  const inside = join(b.workDir, "inside");
  await mkdir(inside);
  const link = await clientOf(tcp);
  const before = await channelOf(link, { clientId: "same" });
  const names = async (client: DaemonClient) =>
    (await client.fetchWorkspaces()).entries.map((workspace) => workspace.id);
  expect(await names(before)).toContain(outside.workspace!.id);

  const linkSession = (await owner.listConnectedClients()).sessions.find(
    (session) => session.servesHostLink,
  )!.sessionId;
  await owner.setAccessSessionScope(linkSession, { pathPrefixes: [inside] });
  await expect.poll(() => before.isConnected, { timeout: 10_000 }).toBe(false);
  expect(await names(link)).toEqual([]);
  const limited = await channelOf(link, { clientId: "same" });
  expect(await names(limited)).toEqual([]);

  await owner.setAccessSessionScope(linkSession, null);
  await expect.poll(() => limited.isConnected, { timeout: 10_000 }).toBe(false);
  expect(await names(await channelOf(link, { clientId: "same" }))).toContain(outside.workspace!.id);
}, 90_000);

test.each([
  ["scope", "open"],
  ["evict", "open"],
  ["credential", "open"],
  ["scope", "closed"],
  ["evict", "closed"],
  ["credential", "closed"],
] as const)(
  "a plugin call that still runs loses what its link loses: %s, with its channel %s",
  async (change, state) => {
    const { b, owner, tcp } = await hostB();
    const project = await owner.openProject(b.workDir);
    const alex = await invitePerson(owner, tcp, [...DAEMON_PERMISSIONS]);
    const link = await clientOf(tcp, alex.device);
    const channel = await channelOf(link);
    const run = async (name: string, meanwhile: () => Promise<unknown>) => {
      const file = join(b.workDir, name);
      void channel.invokePluginRpc(PLUGIN_ID, "slow", { file }).catch(() => {});
      await expect.poll(() => existsSync(`${file}.started`), { timeout: 10_000 }).toBe(true);
      await meanwhile();
      await writeFile(`${file}.go`, "");
      await expect.poll(() => existsSync(file), { timeout: 10_000 }).toBe(true);
      return readFile(file, "utf8");
    };
    const workspaceId = project.workspace!.id;
    expect(await run("before", async () => {})).toContain(workspaceId);

    const after = await run("after", async () => {
      const { sessions } = await owner.listConnectedClients({ includeInternal: true });
      const { sessionId } = sessions.find((session) => session.servesHostLink)!;
      if (state === "closed") {
        const channels = async () =>
          (await owner.listConnectedClients({ includeInternal: true })).sessions.filter(
            (session) => session.viaSessionId,
          ).length;
        await channel.close();
        await expect.poll(channels, { timeout: 10_000 }).toBe(0);
      }
      if (change === "scope")
        await owner.setAccessSessionScope(sessionId, { pathPrefixes: [join(b.workDir, "none")] });
      if (change === "evict") await owner.evictAccessSessions({ sessionId });
      if (change === "credential")
        await owner.revokeAccessCredential(link.getLastServerInfoMessage()!.currentCredentialId!);
      await expect.poll(() => channel.isConnected, { timeout: 10_000 }).toBe(false);
    });
    expect(after).not.toContain(workspaceId);
  },
  90_000,
);
