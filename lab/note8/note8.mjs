// note8.mjs <block> <variant...>: one block of the sitting on mom's Note 8, or its dry run on an emulator (DRY=1).
// The variants are the turns in their order, so "main ahead ahead main" is A B B A.
// Touches only our own test apps, sh.paseo.speed*. Any finger, any other app in front, heat, low battery or low memory
// ends it (exit code 3). guard.sh on the phone stops our apps by itself.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { connect, createServer } from "node:net";
import { loadavg } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

const { REPO, T, SERIAL, HERE } = process.env;
const DRY = Boolean(process.env.DRY);
const ROUND_TRIP = Number(process.env.ROUND_TRIP ?? 75);
const [block, ...turns] = process.argv.slice(2);
const { WebSocketServer } = createRequire(`${REPO}/packages/server/package.json`)("ws");
const out = `${T}/out`;
mkdirSync(out, { recursive: true });
const DIR = "/data/local/tmp/speed";
const appOf = (variant) => `sh.paseo.speed${variant}`;
const adb = (...args) =>
  execFileSync("adb", ["-s", SERIAL, ...args], { encoding: "utf8", maxBuffer: 1 << 27, timeout: 180_000 });
const shell = (command) => adb("shell", command);
const clock = () => new Date().toTimeString().slice(0, 8);
class Stop extends Error {}

if (!DRY && shell("getprop ro.serialno").trim() !== "988e90374e4631384830") throw new Error("not the Note 8");

const inFront = () =>
  /mCurrentFocus=Window\{\S+ u\d+ ([^/}\s]+)/.exec(
    shell("dumpsys window displays | grep mCurrentFocus | grep -v null || true"),
  )?.[1] ?? "none";
const isPlain = (name) => /launcher|trebuchet|^none$|NotificationShade|StatusBar|Keyguard/i.test(name);
const battery = () => {
  const info = shell("dumpsys battery");
  return { level: Number(/level: (\d+)/.exec(info)[1]), heat: Number(/temperature: (\d+)/.exec(info)[1]) / 10 };
};
const freeMB = () => Math.round(Number(/MemAvailable:\s+(\d+)/.exec(shell("cat /proc/meminfo"))[1]) / 1024);
const ourApps = () =>
  shell("pm list packages sh.paseo.speed")
    .split("\n")
    .map((line) => line.trim().replace("package:", ""))
    .filter((name) => name.startsWith("sh.paseo.speed"));
const stopAll = () => {
  for (const name of ourApps()) shell(`am force-stop ${name}`);
};

if (block === "look") {
  // Reads only.
  console.log(clock(), "in front:", inFront(), battery(), "free", freeMB(), "MB");
  console.log(shell("dumpsys power | grep -E 'mWakefulness=|mLastUserActivityTime'; settings get system screen_off_timeout; settings get system screen_brightness; settings get system screen_brightness_mode; wm size; wm density; getprop ro.build.version.release; df -h /data | tail -1"));
  console.log("ours:", ourApps(), "reverse:", adb("reverse", "--list").trim() || "none", shell(`ls ${DIR} 2>&1 || true`).trim());
  process.exit(0);
}
if (block === "begin") {
  const front = inFront();
  const isAsleep = !shell("dumpsys power | grep mWakefulness=").includes("Awake");
  if (!isAsleep && !isPlain(front)) {
    console.log("STOP: somebody has the phone:", front);
    process.exit(3);
  }
  const { level, heat } = battery();
  if (level < 40 || heat > 40 || freeMB() < 1300) {
    console.log("STOP: not ready", level, heat, freeMB());
    process.exit(3);
  }
  const timeout = shell("settings get system screen_off_timeout").trim();
  writeFileSync(`${T}/before.json`, JSON.stringify({ timeout, isAsleep, front, level, heat, free: freeMB(), at: Date.now() }));
  shell(`mkdir -p ${DIR}; rm -f ${DIR}/end; touch ${DIR}/alive`);
  adb("push", `${HERE}/guard.sh`, `${DIR}/guard.sh`);
  shell(`setsid nohup sh ${DIR}/guard.sh ${timeout} > /dev/null 2>&1 < /dev/null &`);
  shell("settings put system screen_off_timeout 600000");
  await sleep(2500);
  console.log("guard runs:", shell("pgrep -f guard.sh || true").trim(), "free", shell(`tail -1 ${DIR}/free.log`).trim());
  shell("input keyevent 224; wm dismiss-keyguard");
  await sleep(1500);
  console.log(clock(), "in front:", inFront());
  process.exit(0);
}
if (block === "end") {
  const { timeout } = JSON.parse(readFileSync(`${T}/before.json`, "utf8"));
  stopAll();
  shell(`touch ${DIR}/end`);
  await sleep(4000);
  writeFileSync(`${out}/free.log`, shell(`cat ${DIR}/free.log || true`));
  console.log(shell(`cat ${DIR}/guard.log || true`).trim());
  for (const name of ourApps()) adb("uninstall", name);
  for (const port of ["tcp:6900", "tcp:6812", "tcp:6910", "tcp:6832"])
    if (adb("reverse", "--list").includes(` ${port} `)) adb("reverse", "--remove", port);
  shell(`settings put system screen_off_timeout ${timeout}; rm -r ${DIR}`);
  const front = inFront();
  if (isPlain(front)) shell("input keyevent 223");
  else console.log("not put to sleep, in front:", front);
  await sleep(2000);
  console.log(
    ["READ BACK", clock()].join(" "),
    "\npackages:", ourApps().length ? ourApps() : "none of ours",
    "\nreverse:", adb("reverse", "--list").trim() || "none",
    "\nprocesses:", shell("ps -A -o NAME,ARGS | grep -iE 'guard.sh|screenrecord|getevent|paseo' | grep -v grep || true").trim() || "none of ours",
    "\nfiles:", shell(`ls -d ${DIR} 2>&1 || true`).trim(),
    "\nmemory free:", freeMB(), "MB",
    "\nbattery:", JSON.stringify(battery()),
    "\ntimeout:", shell("settings get system screen_off_timeout").trim(),
    "\nstate:", shell("dumpsys power | grep mWakefulness=").trim(),
  );
  process.exit(0);
}

// ---- from here on: a block with our app in front
const { serverId, made: chats, big, streams } = JSON.parse(readFileSync(`${T}/world.json`, "utf8"));
const home = chats[3];
const row = (workspaceId) => `sidebar-workspace-row-${serverId}:${workspaceId}`;
const deck = (workspaceId) => ({ chat: `workspace-deck-entry-${serverId}:${workspaceId}` });
const byWorkspace = new Map(chats.map((chat) => [chat.workspaceId, chat]));
/** Which chats each app has opened, over all blocks of the sitting. */
const openedFile = `${T}/opened.json`;
const opened = existsSync(openedFile) ? JSON.parse(readFileSync(openedFile, "utf8")) : {};
const noteOpened = (variant, id) => {
  (opened[variant] ??= []).push(id);
  writeFileSync(openedFile, JSON.stringify(opened));
};

let fingerAt = 0;
const glass = spawn("adb", ["-s", SERIAL, "shell", "-tt", "getevent -lq"], { stdio: ["ignore", "pipe", "ignore"] });
glass.stdout.on("data", (data) => {
  if (fingerAt || !/BTN_TOUCH|ABS_MT_TRACKING_ID|KEY_POWER|KEY_VOLUME|KEY_HOME/.test(String(data))) return;
  fingerAt = Date.now();
  console.log(clock(), "STOP: a finger on the phone");
  stopAll();
  finish(3);
});
const alive = setInterval(() => spawn("adb", ["-s", SERIAL, "shell", `touch ${DIR}/alive`], { stdio: "ignore" }), 25_000);
shell(`touch ${DIR}/alive`);
let current = "none";
function guard() {
  const { level, heat } = battery();
  const free = freeMB();
  if (level <= 34) throw new Stop(`battery at ${level}%`);
  if (heat >= 43) throw new Stop(`${heat} C`);
  if (free < 1100) throw new Stop(`${free} MB free`);
  if (!DRY && new Date().toTimeString() > (process.env.UNTIL ?? "17:35")) throw new Stop("time is up");
  if (shell("pgrep -f guard.sh || true").trim() === "") throw new Stop("the guard on the phone is gone");
  shell("input keyevent 224");
  const front = inFront();
  if (fingerAt || !(front === appOf(current) || isPlain(front))) throw new Stop(`in front: ${front}`);
  return { level, heat, free };
}
/** Android input, only when our app is in front at that moment. */
function input(command) {
  const answer = shell(
    `if dumpsys window displays | grep mCurrentFocus | grep -q ${appOf(current)}; then ${command}; else echo NOT-OURS; fi`,
  );
  if (answer.includes("NOT-OURS")) throw new Stop(`not our app in front, no input: ${inFront()}`);
}
const shot = (name) =>
  inFront() === appOf(current) &&
  writeFileSync(
    `${out}/${name}.png`,
    execFileSync("adb", ["-s", SERIAL, "exec-out", "screencap", "-p"], { maxBuffer: 1 << 27 }),
  );

// The host stands `ROUND_TRIP` ms away, there and back, as his does behind the relay.
const far = createServer((phoneSide) => {
  const host = connect(6812, "127.0.0.1");
  const carry = (from, to) => {
    from.on("data", (chunk) => setTimeout(() => to.destroyed || to.write(chunk), ROUND_TRIP / 2));
    from.on("close", () => setTimeout(() => to.destroy(), ROUND_TRIP / 2));
    from.on("error", () => to.destroy());
  };
  phoneSide.setNoDelay(true);
  host.setNoDelay(true);
  carry(phoneSide, host);
  carry(host, phoneSide);
}).listen(6813, "127.0.0.1");

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
let onCold = () => {};
const answers = new Map();
server.on("connection", (socket) => {
  phone = socket;
  socket.on("error", () => {});
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello !== undefined) return onHello(true);
    if (message.cold) return onCold(message.cold);
    const answer = answers.get(message.id);
    answers.delete(message.id);
    if (message.error) answer?.reject(new Error(message.error));
    else answer?.resolve(message.value);
  });
});
let nextId = 1;
const ask = (name, args) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    answers.set(id, { resolve, reject });
    phone.send(JSON.stringify({ id, name, args }));
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 45_000);
  });

function record(part, sample) {
  if (fingerAt) throw new Stop("a finger");
  appendFileSync(
    `${out}/results.jsonl`,
    `${JSON.stringify({ at: Date.now(), block, turn, variant: current, part, load: loadavg()[0], ...sample })}\n`,
  );
  const { sent, marks, uiFrames, react, heaps, letters, ...rest } = sample;
  console.log(current, part, JSON.stringify({ ...rest, letters: letters?.length }, (_key, value) => (typeof value === "number" ? Math.round(value) : value)));
}
const phoneNow = () => shell("date +%s.%3N").trim();
let lastStart = "0";
const ways = () => {
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", "tcp:6813");
};
async function launch(extras = "") {
  stopAll();
  await sleep(1500);
  ways();
  const hello = new Promise((resolve) => (onHello = resolve));
  const cold = new Promise((resolve) => (onCold = resolve));
  lastStart = phoneNow();
  shell(`am start -n ${appOf(current)}/.MainActivity ${extras}`);
  if (!(await Promise.race([hello, sleep(45_000)]))) throw new Error("the app never said hello");
  return { cold };
}
/** Every step of a start on the phone's own clock, in ms after Android was asked for the app, and every picture. */
function startSteps() {
  const steps = {};
  const uiFrames = [];
  let zero = null;
  const log = shell(
    `logcat -d -v epoch -T ${lastStart} -s ActivityTaskManager:I ActivityManager:I SPEEDMARK:I SPEEDFRAME:I || true`,
  );
  for (const line of log.split("\n")) {
    const at = Number(/^\s*(\d+\.\d+)/.exec(line)?.[1]) * 1000;
    if (/START u0/.test(line) && line.includes(appOf(current))) zero ??= at;
    if (zero === null) continue;
    if (line.includes("Displayed") && line.includes(appOf(current))) steps.displayed ??= at - zero;
    const name = /SPEEDMARK\s*: (\S+)/.exec(line)?.[1];
    if (name) steps[name] ??= at - zero;
    const frame = /SPEEDFRAME\s*: ([\d ]+)/.exec(line)?.[1];
    if (frame) {
      const [due, ...parts] = frame.trim().split(" ").map(Number);
      uiFrames.push([Math.round(due - zero), ...parts]);
    }
  }
  return { zero, steps, uiFrames };
}
let films = 0;
async function film(name, seconds, run) {
  const recording = spawn("adb", [
    "-s",
    SERIAL,
    "shell",
    `screenrecord --bit-rate 12000000 --time-limit ${seconds} ${DIR}/film.mp4`,
  ]);
  const ended = new Promise((resolve) => recording.on("exit", resolve));
  await sleep(1500);
  try {
    return await run();
  } finally {
    await ended;
    adb("pull", `${DIR}/film.mp4`, `${out}/${current}-${name}-${turn}-${(films += 1)}.mp4`);
    shell(`rm ${DIR}/film.mp4`);
  }
}
const drawer = async () => {
  await ask("press", { testID: "menu-button" });
  await sleep(1200);
  await ask("quiet", { ms: 500 });
};
const pss = () => Math.round(Number(/TOTAL PSS:\s+(\d+)/.exec(shell(`dumpsys meminfo ${appOf(current)}`))?.[1] ?? NaN) / 1024);
let hostClient = null;
async function host() {
  if (hostClient) return hostClient;
  const { DaemonClient } = await import(`${REPO}/packages/client/dist/daemon-client.js`);
  hostClient = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `note8-${Date.now()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: true },
  });
  await hostClient.connect();
  return hostClient;
}
async function news(workspaceId) {
  const client = await host();
  const { agentId } = byWorkspace.get(workspaceId);
  const words = `News${Date.now()}`;
  await client.sendAgentMessage(agentId, `${words}: emit 1 coalesced agent stream updates`);
  await client.waitForFinish(agentId, 60_000);
  return words;
}
async function attempt(part, run) {
  const state = guard();
  try {
    await run();
  } catch (error) {
    if (error instanceof Stop) throw error;
    console.log(clock(), current, part, "FAILED", error.message.slice(0, 300), JSON.stringify(state));
    shot(`FAILED-${current}-${part}-${Date.now()}`);
    // The sidebar may still be open: away with it, or the next one fails too.
    await ask("go", { serverId, workspaceId: home.workspaceId }).catch(() => {});
    await sleep(2500);
  }
}
const go = async (workspaceId, ms = 3000) => {
  await ask("go", { serverId, workspaceId });
  await sleep(ms);
};
let turn = 0;

const blocks = {
  async setup() {
    const app = appOf(current);
    const free = freeMB();
    if (free < 1100) throw new Stop(`${free} MB free`);
    adb("install", "-r", `${T}/apk/${current}.apk`);
    // No question about notifications and none shown: the answer is "no", as if tapped.
    shell(`pm set-permission-flags ${app} android.permission.POST_NOTIFICATIONS user-set user-fixed || true`);
    await launch();
    await sleep(3000);
    await ask("addHost", { serverId, endpoint: "localhost:6812" });
    await sleep(8000);
    await go(home.workspaceId, 6000);
    await launch();
    await sleep(8000);
    await drawer();
    const rows = (await ask("ids", { prefix: row("") })).map((id) => id.slice(row("").length));
    // The sidebar folds the older chats of a project once they are read, so only the first three of each.
    const perProject = {};
    const usable = rows.filter((id) => {
      const project = byWorkspace.get(id)?.project;
      return project && (perProject[project] = (perProject[project] ?? 0) + 1) <= 3;
    });
    writeFileSync(`${T}/rows.json`, JSON.stringify(usable));
    shot(`setup-${current}`);
    noteOpened(current, home.workspaceId);
    console.log(current, "rows", rows.length, "in front:", inFront(), "memory", pss(), "MB, free", freeMB());
  },
  /** Opening a chat: new here, saved, in memory, with news, the long one; each kind once on film too. */
  async open() {
    const rows = JSON.parse(readFileSync(`${T}/rows.json`, "utf8")).filter((id) => !opened[current].includes(id));
    const fresh = rows.slice(0, 10);
    if (fresh.length < 10) console.log("only", fresh.length, "chats left for", current);
    // The agents worked while the phone was away: these have the latest news, so the app would read them first.
    for (const id of fresh) await news(id);
    await launch();
    await sleep(30_000);
    const tap = (part, id, until = {}) =>
      attempt(part, async () => {
        await drawer();
        const run = async () =>
          record(part, { round: turn, ...(await ask("measure", { testID: row(id), until: { ...deck(id), ...until } })) });
        await (part.startsWith("film") ? film(part, 5, run) : run());
        noteOpened(current, id);
        await sleep(1000);
      });
    const tapWithNews = async (part, id) => {
      const words = await news(id);
      await sleep(4000);
      await tap(part, id, { news: words });
    };
    const long = () =>
      attempt("long", async () =>
        record("long", {
          ...(await ask("measure", { go: { serverId, workspaceId: big.workspaceId }, until: deck(big.workspaceId) })),
        }),
      );
    await long();
    await sleep(1500);
    for (const id of fresh.slice(0, 5)) await tap("new", id);
    for (const id of fresh.slice(5, 8)) await tapWithNews("new-news", id);
    await tap("film-new", fresh[8]);
    for (const id of [fresh[5], fresh[6], fresh[5], fresh[6]]) await tap("back", id);
    await tap("film-back", fresh[5]);
    for (const id of fresh.slice(0, 2)) await tapWithNews("back-news", id);
    record("memory", { pss: pss(), free: freeMB() });
    await launch();
    await sleep(12_000);
    for (const id of fresh.slice(0, 3)) await tap("saved", id);
    for (const id of fresh.slice(3, 7)) await tapWithNews("saved-news", id);
    await tap("film-saved", fresh[7]);
    await tapWithNews("film-saved-news", fresh[8]);
    await long();
    await attempt("film-long", async () => {
      await go(home.workspaceId);
      await film("film-long", 5, async () =>
        record("film-long", {
          ...(await ask("measure", { go: { serverId, workspaceId: big.workspaceId }, until: deck(big.workspaceId) })),
        }),
      );
    });
    await go(home.workspaceId);
  },
  /** A start from a notification for another chat than the last one: plain, and after a push that prepared the app. */
  async push() {
    const pair = chats.slice(20, 22);
    for (const chat of pair) {
      if (opened[current].includes(chat.workspaceId)) continue;
      await launch();
      await sleep(5000);
      await go(chat.workspaceId, 5000);
      noteOpened(current, chat.workspaceId);
    }
    let next = 0;
    const once = (mode, isFilm) =>
      attempt(mode, async () => {
        const chat = pair[(next += 1) % 2];
        const body = JSON.stringify({
          serverId,
          workspaceId: chat.workspaceId,
          agentId: chat.agentId,
          reason: "finished",
        });
        const extras = `--es google.message_id lab-${Date.now()} --es body '${body}'`;
        const expects = () =>
          ask("expect", { ...deck(chat.workspaceId), agentId: chat.agentId, wanted: ["shown", "news"] });
        const run = async () => {
          if (mode === "plain") {
            await launch(extras);
            return expects();
          }
          stopAll();
          await sleep(1500);
          ways();
          const hello = new Promise((resolve) => (onHello = resolve));
          shell(`am broadcast -f 0x20 -n ${appOf(current)}/.LabWake --es mode ${mode}`);
          if (!(await Promise.race([hello, sleep(30_000)]))) throw new Error("the push did not start the app");
          await sleep(12_000);
          const found = expects();
          await sleep(300);
          lastStart = phoneNow();
          shell(`am start -n ${appOf(current)}/.MainActivity ${extras}`);
          return found;
        };
        const found = await (isFilm ? film(`film-${mode}`, mode === "plain" ? 12 : 30, run) : run());
        await sleep(1500);
        const { zero, steps, uiFrames } = startSteps();
        if (!zero || !found.shown) throw new Error(`no start seen: ${JSON.stringify({ zero, found, steps })}`);
        record(isFilm ? `film-${mode}` : mode, {
          shown: found.shown - zero,
          news: found.news && found.news - zero,
          steps,
          uiFrames,
          free: freeMB(),
        });
        if (next < 3) shot(`${current}-${mode}-${turn}`);
      });
    const modes = current === "push" ? ["plain", "load", "build"] : ["plain"];
    for (let time = 0; time < 4; time += 1) for (const mode of modes) await once(mode, false);
    if (turn < 2) for (const mode of modes) await once(mode, true);
  },
  /** A letter to the screen: with nothing going on, and while a reply comes in. */
  async type() {
    const client = await host();
    await launch();
    await sleep(6000);
    const density = Number(/(\d+)\s*$/.exec(shell("wm density").trim())[1]) / 160;
    const type = (part, workspaceId) =>
      attempt(part, async () => {
        await go(workspaceId, 4000);
        const { x, y, width } = await ask("where", { testID: "message-input-root" });
        const box = `${Math.round((x + width * 0.4) * density)} ${Math.round((y + 30) * density)}`;
        const isUp = () => shell("dumpsys input_method").includes("mInputShown=true");
        input(`input tap ${box}`);
        await sleep(2500);
        if (!isUp()) {
          input(`input tap ${box}`);
          await sleep(2500);
        }
        if (!isUp()) throw new Error(`the box has no focus after a tap at ${box}`);
        const from = phoneNow();
        const typing = ask("typed", { ms: 9000 });
        const start = performance.now();
        let count = 0;
        for (const letter of "thequickbrownfoxjumpsoverthelazydog") {
          if (performance.now() - start > 8600) break;
          input(`input text ${letter}`);
          count += 1;
        }
        const took = performance.now() - start;
        const js = await typing;
        const letters = [
          ...shell(`logcat -d -T ${from} -s SPEEDLETTER:I SPEEDKEY:I || true`).matchAll(/SPEED(?:LETTER|KEY)\s*: (\d+)/g),
        ].map((match) => Number(match[1]));
        shot(`${current}-${part}-${turn}`);
        record(part, { letters, count, pause: took / count, js });
        input("input keyevent BACK");
        await sleep(1000);
      });
    await type("quiet", chats[30 + turn].workspaceId);
    for (const stream of [streams[turn], streams[5 - turn]]) {
      await client.sendAgentMessage(stream.agentId, "Keep going until I stop you.");
      try {
        await type("stream", stream.workspaceId);
      } finally {
        await client.cancelAgent(stream.agentId).catch(() => {});
      }
    }
    await go(home.workspaceId);
  },
};

let isFinished = false;
function finish(code) {
  if (isFinished) return;
  isFinished = true;
  clearInterval(alive);
  glass.kill();
  server.close();
  far.close();
  console.log(clock(), "end of", block, JSON.stringify({ ...battery(), free: freeMB() }));
  process.exit(code);
}
try {
  const first = guard();
  for (const [index, variant] of turns.entries()) {
    turn = index;
    current = variant;
    // Every turn starts as warm as the first one, give or take a degree and a half.
    for (let waited = 0; waited < 180 && battery().heat > first.heat + 1.5; waited += 10) await sleep(10_000);
    console.log(clock(), block, "turn", index, variant, JSON.stringify(guard()));
    await blocks[block]();
    stopAll();
    await sleep(1500);
  }
  finish(0);
} catch (error) {
  console.log(clock(), "STOP:", error.message);
  stopAll();
  finish(error instanceof Stop ? 3 : 1);
}
