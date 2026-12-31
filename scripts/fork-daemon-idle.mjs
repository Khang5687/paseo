#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Answers "can the daemon be swapped now without interrupting work?" for scripts/fork-daemon.sh
// (Mac) and scripts/fork-remote-daemon.sh (SSH hosts). See "Running the fork" in CLAUDE.md.
//
//   node fork-daemon-idle.mjs --modules <dir> [--home <PASEO_HOME>]
//
// <dir> holds node_modules/@getpaseo/{client,server} with built dist/ (a repo checkout, or
// Paseo.app/Contents/Resources/app.asar run under the app's Helper with ELECTRON_RUN_AS_NODE=1).
// Prints one line per thing still working. Exit 0 idle, 1 busy, 2 could not ask the daemon.
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

function agentReasons(agent) {
  const reasons = [];
  const name = agent.title?.trim() || agent.id.slice(0, 8);
  if (agent.status === "running" || agent.status === "initializing") {
    reasons.push(`agent ${name} is ${agent.status}`);
  }
  const permissions = agent.pendingPermissions?.length ?? 0;
  if (permissions > 0) {
    reasons.push(`agent ${name} waits on ${permissions} permission request(s)`);
  }
  const queued = agent.queue?.count ?? 0;
  if (queued > 0 && !agent.queue?.held && agent.status === "idle" && permissions === 0) {
    reasons.push(`agent ${name} has ${queued} queued message(s) about to send`);
  }
  return reasons;
}

/**
 * What keeps the daemon busy. Empty means a restart interrupts nothing: agents waiting for a
 * person (finished, attention, error) are idle, and so is a held queue. A queue that is not
 * held drains into an idle agent on its own, so it counts as work about to start.
 */
export function busyReasons({ agents, workspaces, schedules }) {
  const reasons = agents.flatMap(agentReasons);
  for (const workspace of workspaces) {
    const subagents = workspace.runningSubagentCount ?? 0;
    if (subagents > 0) {
      reasons.push(
        `workspace ${workspace.name ?? workspace.id} has ${subagents} running subagent(s)`,
      );
    }
  }
  for (const schedule of schedules) {
    if (schedule.runs?.some((run) => run.status === "running")) {
      reasons.push(`schedule ${schedule.name ?? schedule.id} has a run in progress`);
    }
  }
  return reasons;
}

function readLegacyCredential(paseoHome) {
  try {
    return readFileSync(path.join(paseoHome, "local-credential"), "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}

async function fetchPages(fetchPage) {
  const entries = [];
  let cursor;
  do {
    const payload = await fetchPage({ limit: 200, ...(cursor ? { cursor } : {}) });
    entries.push(...payload.entries);
    cursor = payload.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return entries;
}

/**
 * Ask in stages, cheapest first: agents and workspaces, then idle agents' queues, then schedules.
 * A busy stage is the whole answer, so later requests are skipped.
 */
async function readDaemonState(client) {
  const filter = { includeBackground: true };
  const agentEntries = await fetchPages((page) =>
    client.fetchAgents({ filter, sort: [{ key: "created_at", direction: "desc" }], page }),
  );
  const workspaces = await fetchPages((page) => client.fetchWorkspaces({ filter, page }));
  const agents = agentEntries.map(({ agent }) => agent);
  const schedules = [];
  const state = { agents, workspaces, schedules };
  if (busyReasons(state).length > 0) return state;

  await Promise.all(
    agents.map(async (agent) => {
      agent.queue = await readQueue(client, agent);
    }),
  );
  if (busyReasons(state).length > 0) return state;

  for (const summary of (await client.scheduleList()).schedules) {
    const { schedule } = await client.scheduleInspect({ id: summary.id });
    if (!schedule) continue;
    schedules.push(schedule);
    if (schedule.runs?.some((run) => run.status === "running")) break;
  }
  return state;
}

async function loadState({ modules, home }) {
  const requireFrom = createRequire(path.join(modules, "package.json"));
  const load = (specifier) => import(pathToFileURL(requireFrom.resolve(specifier)).href);
  const { createHostClient } = await load("@getpaseo/client/node");
  const control = await load("@getpaseo/server/daemon-control");
  const paseoHome = home ?? control.resolvePaseoHome(process.env);
  // The modules are the release about to start; the daemon asked is the one running now, which
  // may be older. A daemon with owner IPC publishes `ownerEndpoint` and needs no password; an
  // older one takes its per-run local-credential file (`legacyLocalCredential` in clients with
  // owner IPC, the `localCredential` callback in older ones).
  const { listen, ownerEndpoint } = await control.waitForDaemonReady(paseoHome, {
    timeoutMs: 10_000,
  });
  let clientId = "cid_fork_daemon_swap";
  try {
    clientId = readFileSync(path.join(paseoHome, "cli-client-id"), "utf8").trim() || clientId;
  } catch {}
  const password = ownerEndpoint ? undefined : process.env.PASEO_PASSWORD || undefined;
  const legacyCredential = ownerEndpoint || password ? undefined : readLegacyCredential(paseoHome);
  const client = createHostClient(ownerEndpoint ?? listen, {
    clientId,
    clientType: "cli",
    ...(password ? { password } : {}),
    ...(legacyCredential
      ? { legacyLocalCredential: legacyCredential, localCredential: () => legacyCredential }
      : {}),
    connectTimeoutMs: 10_000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return await readDaemonState(client);
  } finally {
    await client.close();
  }
}

/** Only an idle agent's queue is about to drain; hosts without the daemon queue have none. */
async function readQueue(client, agent) {
  if (agent.status !== "idle") return undefined;
  if (client.getLastServerInfoMessage()?.features?.agentMessageQueue !== true) return undefined;
  const { held, items } = await client.listAgentQueue(agent.id);
  return { held, count: items.filter((item) => item.state === "queued").length };
}

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (flag === "--modules" && value) options.modules = path.resolve(value);
    else if (flag === "--home" && value) options.home = path.resolve(value);
    else throw new Error(`usage: fork-daemon-idle.mjs --modules <dir> [--home <dir>]`);
  }
  if (!options.modules) throw new Error("--modules is required");
  return options;
}

async function main() {
  let state;
  try {
    state = await loadState(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.log(`cannot check: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
  const reasons = busyReasons(state);
  for (const reason of reasons) console.log(reason);
  process.exit(reasons.length === 0 ? 0 : 1);
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (import.meta.url === pathToFileURL(invokedPath).href) await main();
