import { mkdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createTempDirSync, removeTempDir } from "../../test-utils/temp-dir.js";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";

import { withTimeout } from "../../utils/promise-timeout.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

// A change that only one client's sequenced fetch finds takes a sequence number. If only that
// client hears it, the other client's cursor later moves past it on an unrelated live update and
// its catch-up fetch never returns it. Each test fails with a timeout when the change stays with
// the client that fetched it.

const STAMP = "2026-12-13T08:00:00.000Z";

const cleanupPaths = new Set<string>();
const cleanupDaemons = new Set<TestPaseoDaemon>();
const cleanupClients = new Set<DaemonClient>();
const cleanupListeners = new Set<() => void>();

type AgentUpdate = Extract<SessionOutboundMessage, { type: "agent_update" }>["payload"];
type WorkspaceUpdate = Extract<SessionOutboundMessage, { type: "workspace_update" }>["payload"];

afterEach(async () => {
  for (const unsubscribe of cleanupListeners) unsubscribe();
  cleanupListeners.clear();
  await Promise.all(Array.from(cleanupClients, (client) => client.close().catch(() => undefined)));
  cleanupClients.clear();
  await Promise.all(Array.from(cleanupDaemons, (daemon) => daemon.close().catch(() => undefined)));
  cleanupDaemons.clear();
  await Promise.all(Array.from(cleanupPaths, (target) => removeTempDir(target)));
  cleanupPaths.clear();
});

function tempDir(prefix: string): string {
  const dir = createTempDirSync(prefix, { cleanup: "manual" });
  cleanupPaths.add(dir);
  return dir;
}

async function connect(daemon: TestPaseoDaemon): Promise<DaemonClient> {
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  cleanupClients.add(client);
  await client.connect();
  return client;
}

function waitForMessage<T>(
  client: DaemonClient,
  label: string,
  match: (message: SessionOutboundMessage) => T | null,
): Promise<T> {
  const { promise, resolve } = Promise.withResolvers<T>();
  const unsubscribe = client.subscribeRawMessages((message) => {
    const found = match(message);
    if (found === null) return;
    cleanupListeners.delete(unsubscribe);
    unsubscribe();
    resolve(found);
  });
  cleanupListeners.add(unsubscribe);
  return withTimeout({ promise, timeoutMs: 10_000, label });
}

test("an agent change one client's agent fetch finds reaches every other client", async () => {
  const projectRoot = tempDir("paseo-found-agent-project-");
  const paseoHomeRoot = tempDir("paseo-found-agent-home-");
  const paseoHome = path.join(paseoHomeRoot, ".paseo");
  mkdirSync(path.join(paseoHome, "projects"), { recursive: true });
  mkdirSync(path.join(paseoHome, "agents"), { recursive: true });
  writeFileSync(
    path.join(paseoHome, "projects", "projects.json"),
    JSON.stringify([
      {
        projectId: "proj-found",
        rootPath: projectRoot,
        kind: "non_git",
        displayName: "Before",
        customName: null,
        createdAt: STAMP,
        updatedAt: STAMP,
        archivedAt: null,
      },
    ]),
  );
  writeFileSync(
    path.join(paseoHome, "projects", "workspaces.json"),
    JSON.stringify([
      {
        workspaceId: "ws-found",
        projectId: "proj-found",
        cwd: projectRoot,
        kind: "directory",
        displayName: "found",
        title: null,
        branch: null,
        baseBranch: null,
        createdAt: STAMP,
        updatedAt: STAMP,
        archivedAt: null,
      },
    ]),
  );
  writeFileSync(
    path.join(paseoHome, "agents", "agent-found.json"),
    JSON.stringify({
      id: "agent-found",
      provider: "codex",
      cwd: projectRoot,
      workspaceId: "ws-found",
      createdAt: STAMP,
      updatedAt: STAMP,
      lastActivityAt: STAMP,
      lastUserMessageAt: null,
      title: "found",
      labels: {},
      lastStatus: "closed",
      lastModeId: "full-access",
      config: null,
      persistence: null,
    }),
  );

  const daemon = await createTestPaseoDaemon({ paseoHomeRoot, cleanup: false });
  cleanupDaemons.add(daemon);
  const lister = await connect(daemon);
  const other = await connect(daemon);
  const listed = await lister.fetchAgents({
    scope: "active",
    subscribe: {},
    sync: {},
  });
  const seen = await other.fetchAgents({
    scope: "active",
    subscribe: {},
    sync: {},
  });
  expect(seen.entries.find((entry) => entry.agent.id === "agent-found")?.project).toMatchObject({
    projectName: "Before",
  });

  // A project rename moves every agent's placement but sends no agent_update, so only the
  // next agent fetch finds it.
  await lister.renameProject("proj-found", "After");
  const otherHeard = waitForMessage(other, "agent_update with the renamed placement", (message) =>
    message.type === "agent_update" &&
    message.payload.kind === "upsert" &&
    message.payload.agent.id === "agent-found" &&
    message.payload.project.projectName === "After"
      ? (message.payload as AgentUpdate)
      : null,
  );
  const caughtUp = await lister.fetchAgents({
    scope: "active",
    sync: {
      generation: listed.sync!.generation,
      afterSeq: listed.sync!.headSeq,
    },
  });
  const found = caughtUp.entries.find((entry) => entry.agent.id === "agent-found");
  expect(found?.project.projectName).toBe("After");

  const heard = await otherHeard;
  expect(heard).toMatchObject({
    seq: found?.syncSeq,
    generation: caughtUp.sync?.generation,
  });
}, 30_000);

test("a workspace change one client's workspace fetch finds reaches every other client", async () => {
  const projectRoot = tempDir("paseo-found-workspace-project-");
  const paseoHomeRoot = tempDir("paseo-found-workspace-home-");
  await writeFile(
    path.join(projectRoot, "paseo.json"),
    JSON.stringify({
      scripts: {
        sleeper: {
          type: "script",
          command: `node -e "setInterval(() => {}, 60000)"`,
        },
      },
    }),
  );

  const daemon = await createTestPaseoDaemon({ paseoHomeRoot, cleanup: false });
  cleanupDaemons.add(daemon);
  const lister = await connect(daemon);
  const other = await connect(daemon);
  const opened = await lister.openProject(projectRoot);
  expect(opened.error).toBeNull();
  const workspaceId = opened.workspace!.id;
  const listed = await lister.fetchWorkspaces({ subscribe: {}, sync: {} });
  await other.fetchWorkspaces({ subscribe: {}, sync: {} });

  // A script's runtime state reaches clients as script_status_update, never as a
  // workspace_update, so only the next workspace fetch finds the descriptor's new scripts.
  const otherRunning = waitForMessage(other, "script_status_update running", (message) =>
    message.type === "script_status_update" &&
    message.payload.workspaceId === workspaceId &&
    message.payload.scripts.some((script) => script.lifecycle === "running")
      ? true
      : null,
  );
  await other.observeEvents(["script_status_update"]).ready;
  expect((await lister.startWorkspaceScript(workspaceId, "sleeper")).error).toBeNull();
  await otherRunning;

  const isRunning = (workspace: { scripts: { scriptName: string; lifecycle: string }[] }) =>
    workspace.scripts.some(
      (script) => script.scriptName === "sleeper" && script.lifecycle === "running",
    );
  const otherHeard = waitForMessage(other, "workspace_update with the running script", (message) =>
    message.type === "workspace_update" &&
    message.payload.kind === "upsert" &&
    message.payload.workspace.id === workspaceId &&
    isRunning(message.payload.workspace)
      ? (message.payload as WorkspaceUpdate)
      : null,
  );
  const caughtUp = await lister.fetchWorkspaces({
    sync: {
      generation: listed.sync!.generation,
      afterSeq: listed.sync!.headSeq,
    },
  });
  const found = caughtUp.entries.find((entry) => entry.id === workspaceId);
  expect(found && isRunning(found)).toBe(true);

  const heard = await otherHeard;
  expect(heard).toMatchObject({ seq: found?.syncSeq });

  expect((await lister.stopWorkspaceScript(workspaceId, "sleeper")).error).toBeNull();
}, 30_000);
