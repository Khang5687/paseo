// Starts, stops and loads the host of each variant. /tmp/v/<name> is the variant's built tree, /tmp/homes/<name> its
// data. The host always runs on cores 0 and 1, so the browser or the phone keeps the other cores when the host is busy.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, openSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { fillChat, makeChat } from "./seed.mjs";
import { CHAT_TITLE, LONG_TITLE, PORT, WORDS } from "./words.mjs";

export const OUT = "/tmp/out";
export const treeOf = (variant) => `/tmp/v/${variant}`;
const homeOf = (variant) => `/tmp/homes/${variant}`;
const HOST_CORES = "0,1";
let running = null;

export async function connect(variant, left = 60) {
  const { DaemonClient } = await import(`${treeOf(variant)}/packages/client/dist/daemon-client.js`);
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${PORT}/ws`,
    clientId: `lab-${randomUUID()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    if (left === 0) throw error;
    await sleep(500);
    return connect(variant, left - 1);
  }
}

/** `app` names the variant whose web app this host hands out. */
export async function startHost(variant, { emptyIndex = false, app = variant } = {}) {
  const home = homeOf(variant);
  if (emptyIndex) rmSync(`${home}/search`, { recursive: true, force: true });
  const log = openSync(`${OUT}/daemon-${variant}.log`, "a");
  const { GITHUB_ACTIONS, CI, ...rest } = process.env;
  const script = `${treeOf(variant)}/packages/server/dist/scripts/supervisor-entrypoint.js`;
  const child = spawn("taskset", ["-c", HOST_CORES, process.execPath, script], {
    cwd: treeOf(variant),
    stdio: ["ignore", log, log],
    env: {
      ...rest,
      PASEO_HOME: home,
      PASEO_LISTEN: `127.0.0.1:${PORT}`,
      PASEO_RELAY_ENABLED: "false",
      PASEO_NODE_ENV: "development",
      PASEO_DICTATION_ENABLED: "false",
      PASEO_WEB_UI_ENABLED: "true",
      PASEO_WEB_UI_DIST_DIR: `/tmp/dist/${app}`,
    },
  });
  running = { child, ended: new Promise((resolve) => child.once("exit", resolve)) };
  await (await connect(variant)).close();
}
export async function stopHost() {
  if (!running) return;
  running.child.kill("SIGTERM");
  await running.ended;
  running = null;
  // Its worker lets go of the port a moment later.
  await sleep(1000);
}

/** Every message is in the search index, which fills in the background. */
export async function waitForIndex(variant) {
  const client = await connect(variant);
  const start = performance.now();
  for (;;) {
    const page = await client.searchAgentMessages({ query: WORDS.last });
    if (page.results.length > 0 && page.indexing.indexed >= page.indexing.total) break;
    if (performance.now() - start > 180_000) throw new Error(JSON.stringify(page).slice(0, 500));
    await sleep(500);
  }
  await client.close();
  await sleep(2000);
  return performance.now() - start;
}

/** One chat for all variants: made by the first, copied for the others, so each may change its own file. */
export async function seed(variants) {
  const [first, ...others] = variants;
  mkdirSync(homeOf(first), { recursive: true });
  await startHost(first);
  const client = await connect(first);
  const world = await makeChat(client, CHAT_TITLE, "harness");
  world.long = await makeChat(client, LONG_TITLE, "photos");
  await client.close();
  await stopHost();
  const stats = await fillChat({
    tree: treeOf(first),
    home: homeOf(first),
    agentId: world.agentId,
  });
  console.log("the chat:", JSON.stringify(stats));
  for (const name of others) cpSync(homeOf(first), homeOf(name), { recursive: true });
  return world;
}

let load = [];
/** Three programs that eat the host's cores, and another client that keeps asking the host for pages of the chat. */
export async function startLoad(variant, agentId) {
  const client = fileURLToPath(new URL("load.mjs", import.meta.url));
  const spin = "for (;;);";
  load = [
    ...Array.from({ length: 3 }, () => ["-e", spin]),
    [client, variant, agentId],
  ].map((args) =>
    spawn("taskset", ["-c", HOST_CORES, process.execPath, ...args], { stdio: "inherit" }),
  );
  await sleep(4000);
}
export async function stopLoad() {
  for (const child of load) child.kill("SIGKILL");
  load = [];
  await sleep(1000);
}

/** Where the only message with this word is in the chat's history. */
export async function placeOfWord(variant, agentId, query) {
  const client = await connect(variant);
  const { locations } = await client.searchAgentTimeline({ agentId, query });
  await client.close();
  return locations[0].seq;
}

/** The host alone, without an app: ms to the first page of locations and to the last. */
export async function timeHost(variant, agentId, query) {
  const client = await connect(variant);
  const { features } = client.getLastServerInfoMessage() ?? {};
  const anyAccent = features?.timelineSearchAnyAccent === true;
  const start = performance.now();
  let first = null;
  let places = 0;
  let pages = 0;
  let cursor;
  do {
    const page = await client.searchAgentTimeline({ agentId, query, cursor, anyAccent });
    first ??= performance.now() - start;
    places += page.locations.length;
    pages += 1;
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  const all = performance.now() - start;
  await client.close();
  return { first, all, places, pages };
}

process.on("exit", () => {
  running?.child.kill("SIGTERM");
  for (const child of load) child.kill("SIGKILL");
});
