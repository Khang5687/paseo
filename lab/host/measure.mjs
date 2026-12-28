// Lab only. measure.mjs <dist of the server package>: what an idle host uses, with its always-on timers taken out one at a time.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";

const dist = path.resolve(process.argv[2]);
const out = process.argv[3];
const socketFile = path.join(dist, "server/server/websocket-server.js");
const recorderFile = path.join(dist, "server/server/stop-recorder.js");
const originals = new Map([socketFile, recorderFile].map((file) => [file, readFileSync(file, "utf8")]));
const cut = (file, from, to) => {
  const text = readFileSync(file, "utf8");
  if (!text.includes(from)) throw new Error(`${from} is not in ${file}`);
  writeFileSync(file, text.replace(from, to));
};
const noMonitor = () => cut(socketFile, "this.eventLoopDelayMonitor.enable();", "");
const noBeat = () => cut(recorderFile, "BEAT_MS = 50", "BEAT_MS = 2_000_000");
const variants = {
  live: () => {},
  "no delay monitor": noMonitor,
  "no recorder beat": noBeat,
  neither: () => (noMonitor(), noBeat()),
  fixed: () => {
    for (const file of originals.keys()) writeFileSync(file, readFileSync(path.join(process.argv[4], path.basename(file)), "utf8"));
  },
};

function seconds(text) {
  const [clock, days] = text.split("-").toReversed();
  return clock.split(":").reduce((all, part) => all * 60 + Number(part), 0) + Number(days ?? 0) * 86_400;
}
function family(root) {
  const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,time=,args="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return match ? [{ pid: +match[1], parent: +match[2], time: match[3], args: match[4] }] : [];
    });
  const ours = new Set([root]);
  for (let size = 0; size !== ours.size; ) {
    size = ours.size;
    for (const row of rows) if (ours.has(row.parent)) ours.add(row.pid);
  }
  return new Map(
    rows
      .filter((row) => ours.has(row.pid))
      .map((row) => {
        let cpu = seconds(row.time);
        if (process.platform === "linux") {
          const stat = readFileSync(`/proc/${row.pid}/stat`, "utf8");
          const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
          cpu = (+fields[11] + +fields[12]) / 100;
        }
        return [row.pid, { cpu, args: row.args.slice(0, 110) }];
      }),
  );
}
/** Samples one process through Node's inspector, which SIGUSR1 opens. */
async function profile(pid, file) {
  process.kill(pid, "SIGUSR1");
  await sleep(1500);
  const [target] = await (await fetch("http://127.0.0.1:9229/json")).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.on("open", resolve));
  const waiting = new Map();
  let next = 1;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    waiting.get(message.id)?.(message.result);
  });
  const send = (method, params) =>
    new Promise((resolve) => {
      waiting.set(next, resolve);
      socket.send(JSON.stringify({ id: next++, method, params }));
    });
  await send("Profiler.enable");
  await send("Profiler.setSamplingInterval", { interval: 200 });
  await send("Profiler.start");
  await sleep(60_000);
  const { profile } = await send("Profiler.stop");
  writeFileSync(file, JSON.stringify(profile));
  await send("Runtime.evaluate", { expression: "setTimeout(() => process._debugEnd(), 100)" });
  socket.close();
  await sleep(1000);
}

const rows = [];
for (const round of [1, 2])
  for (const name of round === 1 ? Object.keys(variants) : Object.keys(variants).toReversed()) {
    for (const [file, text] of originals) writeFileSync(file, text);
    variants[name]();
    const home = mkdtempSync(path.join(tmpdir(), "host-idle-"));
    const host = spawn(process.execPath, [path.join(dist, "scripts/supervisor-entrypoint.js")], {
      env: { ...process.env, PASEO_HOME: home, PASEO_LISTEN: "127.0.0.1:6899", PASEO_RELAY_ENABLED: "false", PASEO_DICTATION_ENABLED: "false", GITHUB_ACTIONS: "", CI: "" },
      stdio: "ignore",
    });
    await sleep(100_000);
    const before = family(host.pid);
    const at = performance.now();
    await sleep(120_000);
    const after = family(host.pid);
    const minutes = (performance.now() - at) / 60_000;
    for (const [pid, { cpu, args }] of after) {
      const row = { name, round, msPerMinute: Math.round(((cpu - (before.get(pid)?.cpu ?? 0)) * 1000) / minutes), args };
      rows.push(row);
      console.log(JSON.stringify(row));
      if (round === 1 && row.msPerMinute > 20 && name === "neither")
        await profile(pid, `${out}/${name}-${pid}.cpuprofile`).catch((error) => console.log("profile", pid, String(error)));
    }
    host.kill("SIGTERM");
    await sleep(5000);
  }
writeFileSync(`${out}/rows.json`, JSON.stringify(rows, null, 1));
process.exit(0);
