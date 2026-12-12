import { mkdtempSync, realpathSync } from "node:fs";
import { rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";

import { withTimeout } from "../../utils/promise-timeout.js";
import { DaemonClient, type DaemonEvent } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const cleanupPaths = new Set<string>();
const cleanupDaemons = new Set<TestPaseoDaemon>();
const cleanupClients = new Set<DaemonClient>();
const cleanupListeners = new Set<() => void>();

type ProjectUpdatePayload = Extract<DaemonEvent, { type: "project.update" }>["payload"];

const PNG_1X1 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00,
]);

function waitForIconRevision(
  client: DaemonClient,
  projectId: string,
  matches: (revision: string | undefined) => boolean,
): Promise<ProjectUpdatePayload> {
  const { promise, resolve } = Promise.withResolvers<ProjectUpdatePayload>();
  const unsubscribe = client.on("project.update", (message) => {
    const payload = message.payload;
    if (payload.kind !== "upsert" || payload.project.projectId !== projectId) return;
    if (!matches(payload.project.projectIconRevision)) return;
    cleanupListeners.delete(unsubscribe);
    unsubscribe();
    resolve(payload);
  });
  cleanupListeners.add(unsubscribe);
  return withTimeout({
    promise,
    timeoutMs: 10_000,
    label: "project.update with the new icon revision",
  });
}

async function connectedClient(daemon: TestPaseoDaemon): Promise<DaemonClient> {
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  cleanupClients.add(client);
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  await client.observeEvents(["project.update"]).ready;
  return client;
}

afterEach(async () => {
  for (const unsubscribe of cleanupListeners) unsubscribe();
  cleanupListeners.clear();
  await Promise.all(Array.from(cleanupClients, (client) => client.close().catch(() => undefined)));
  cleanupClients.clear();
  await Promise.all(Array.from(cleanupDaemons, (daemon) => daemon.close().catch(() => undefined)));
  cleanupDaemons.clear();
  await Promise.all(
    Array.from(cleanupPaths, (target) => rm(target, { recursive: true, force: true })),
  );
  cleanupPaths.clear();
});

test("an icon file added to or removed from a project root reaches every connected client", async () => {
  const projectRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "paseo-icon-refresh-")));
  const paseoHomeRoot = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), "paseo-icon-refresh-home-")),
  );
  cleanupPaths.add(projectRoot);
  cleanupPaths.add(paseoHomeRoot);

  const daemon = await createTestPaseoDaemon({ paseoHomeRoot, cleanup: false });
  cleanupDaemons.add(daemon);
  const adder = await connectedClient(daemon);
  const other = await connectedClient(daemon);

  const added = await adder.addProject(projectRoot);
  const projectId = added.project!.projectId;
  expect(added.project?.projectIconRevision).toBe("automatic:none:v1");

  const isFound = (revision: string | undefined) => /^automatic:[a-f0-9]{64}$/.test(revision ?? "");
  const adderFound = waitForIconRevision(adder, projectId, isFound);
  const otherFound = waitForIconRevision(other, projectId, isFound);
  await writeFile(path.join(projectRoot, "icon.png"), PNG_1X1);
  const [found] = await Promise.all([adderFound, otherFound]);

  expect(found).toMatchObject({
    kind: "upsert",
    project: { projectId, projectRootPath: projectRoot },
  });
  await expect(other.getProjectIcon(projectId)).resolves.toMatchObject({
    icon: { data: PNG_1X1.toString("base64"), mimeType: "image/png" },
    error: null,
  });

  const isNone = (revision: string | undefined) => revision === "automatic:none:v1";
  const adderGone = waitForIconRevision(adder, projectId, isNone);
  const otherGone = waitForIconRevision(other, projectId, isNone);
  await unlink(path.join(projectRoot, "icon.png"));
  await Promise.all([adderGone, otherGone]);

  await expect(other.getProjectIcon(projectId)).resolves.toMatchObject({ icon: null, error: null });
}, 30_000);
