// host.mjs start|stop|fill: see host.sh.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect as connectPort } from "node:net";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { CHAT_TITLE, PORT, WORDS } from "./words.mjs";

const here = import.meta.dirname;
const release =
  process.env.RELEASE ?? "/home/k/paseo-fork/releases/74cc4875aa8fe304b54f69cadc1e52786b361430";
const home = `${here}/home`;
const IDS = `${here}/ids.json`;
const PID = `${here}/host.pid`;
const LOG = `${here}/host.log`;
const readIds = () => JSON.parse(readFileSync(IDS, "utf8"));

function runningPid() {
  if (!existsSync(PID)) return null;
  const pid = Number(readFileSync(PID, "utf8"));
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}
const isPortOpen = () =>
  new Promise((resolve) => {
    const socket = connectPort(PORT, "127.0.0.1");
    socket.on("connect", () => (socket.destroy(), resolve(true)));
    socket.on("error", () => resolve(false));
  });

async function launch() {
  if (runningPid() || (await isPortOpen()))
    throw new Error(`port ${PORT} is taken; if it is this daemon: host.sh stop`);
  for (const name of ["home", "user", "run", "projects"]) mkdirSync(`${here}/${name}`, { recursive: true });
  chmodSync(`${here}/run`, 0o700);
  const log = openSync(LOG, "w");
  const command = [
    // Nothing of this shell's surroundings reaches the daemon.
    "env", "-i",
    `HOME=${here}/user`, `USER=${process.env.USER ?? "k"}`, "SHELL=/bin/bash", "LANG=en_US.UTF-8",
    `PATH=${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, `XDG_RUNTIME_DIR=${here}/run`,
    `PASEO_HOME=${home}`, `PASEO_LISTEN=127.0.0.1:${PORT}`, "PASEO_RELAY_ENABLED=false",
    "PASEO_NODE_ENV=development", "PASEO_DICTATION_ENABLED=false", "PASEO_WEB_UI_ENABLED=false",
    process.execPath, `${release}/packages/server/dist/scripts/supervisor-entrypoint.js`,
  ];
  // devrun keeps the daemon inside a memory box; GitHub's machine has no devrun.
  if (spawnSync("which", ["devrun"]).status === 0) command.unshift("devrun");
  const child = spawn(command[0], command.slice(1), {
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, DEVRUN_WAIT: process.env.DEVRUN_WAIT ?? "120" },
  });
  let ended = null;
  child.on("exit", (code) => (ended = code ?? "a signal"));
  writeFileSync(PID, String(child.pid));
  while (!(await isPortOpen())) {
    if (ended !== null)
      throw new Error(`the daemon did not start (${ended}):\n${readFileSync(LOG, "utf8").slice(-2000)}`);
    await sleep(500);
  }
  child.unref();
}
async function stop() {
  const pid = runningPid();
  if (pid) process.kill(pid, "SIGTERM");
  for (let left = 60; runningPid() || (await isPortOpen()); left -= 1) {
    if (left === 0) throw new Error("the daemon is still there");
    await sleep(500);
  }
  rmSync(PID, { force: true });
  console.log("the daemon is stopped");
}

async function connect(left = 120) {
  const { DaemonClient } = await import(`${release}/packages/client/dist/daemon-client.js`);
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
    return connect(left - 1);
  }
}
/** Every message is in the index, and a search finds the one message with an old word. */
async function ready() {
  const client = await connect();
  for (const end = Date.now() + 180_000; ; await sleep(500)) {
    const page = await client.searchAgentMessages({ query: WORDS.last });
    if (page.results.length > 0 && page.indexing.indexed >= page.indexing.total) {
      console.log("the index is ready:", JSON.stringify(page.indexing));
      break;
    }
    if (Date.now() > end) throw new Error(`the index is not ready: ${JSON.stringify(page).slice(0, 500)}`);
  }
  const { locations } = await client.searchAgentTimeline({ agentId: readIds().agentId, query: WORDS.middle });
  if (locations.length !== 1) throw new Error(`${WORDS.middle}: ${locations.length} matches instead of 1`);
  console.log(`${WORDS.middle}: 1 match, at ${locations[0].seq}`);
  await client.close();
}

const steps = {
  async start() {
    if (!existsSync(IDS)) throw new Error("no ids.json: host.sh fill first");
    await launch();
    await ready().catch(async (error) => {
      await stop();
      throw error;
    });
    console.log(`the daemon runs on 127.0.0.1:${PORT}`);
  },
  stop,
  async fill() {
    if (existsSync(IDS)) throw new Error(`${home} is filled already`);
    process.env.PROJECTS = `${here}/projects`;
    const { fillChat, makeChat } = await import("./seed.mjs");
    await launch();
    let ids;
    try {
      const client = await connect();
      ids = await makeChat(client, CHAT_TITLE, "harness");
      await client.close();
    } finally {
      await stop();
    }
    console.log("the chat:", JSON.stringify(await fillChat({ tree: release, home, agentId: ids.agentId })));
    writeFileSync(IDS, `${JSON.stringify(ids, null, 2)}\n`);
    console.log("ids:", JSON.stringify(ids));
  },
};
const step = steps[process.argv[2]];
if (!step) {
  console.error("host.sh start|stop|fill");
  process.exit(2);
}
try {
  await step();
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
