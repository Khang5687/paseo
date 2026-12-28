// Lab only. control.mjs <out> <rounds> <variant...>: drives the app on the emulator through driver.js and prints a table.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer, connect } from "node:net";
import { randomFillSync } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { WebSocketServer } from "ws";

// "far": the host at a distance. now-150 stands for 150 ms there and back; the seed and the lab itself stay near.
const isFar = process.env.LABEL.includes("far");
let roundTrip = 0;
/** Bytes a second from the phone, 0 for no limit. */
let slowUp = 0;
const carried = { up: 0, down: 0 };
/** When each page of messages went to the phone. */
const pages = [];
if (isFar)
  createServer((phone) => {
    const host = connect(6812, "127.0.0.1");
    const carry = (from, to, way) => {
      let free = 0;
      from.on("data", (chunk) => {
        carried[way] += chunk.length;
        if (way === "down" && chunk.includes("fetch_agent_timeline_response")) pages.push(performance.now());
        const now = performance.now();
        const takes = way === "up" && slowUp ? (chunk.length / slowUp) * 1000 : 0;
        free = Math.max(free, now) + takes;
        // The phone must feel that the way is slow: nothing more is taken from it meanwhile.
        if (takes > 0) {
          from.pause();
          setTimeout(() => from.resume(), free - now);
        }
        setTimeout(() => to.destroyed || to.write(chunk), roundTrip / 2 + free - now);
      });
      from.on("close", () => setTimeout(() => to.destroy(), roundTrip / 2));
      from.on("error", () => to.destroy());
    };
    phone.setNoDelay(true);
    host.setNoDelay(true);
    carry(phone, host, "up");
    carry(host, phone, "down");
  }).listen(6813, "127.0.0.1");
const hostPort = isFar ? "tcp:6813" : "tcp:6812";

const [out, rounds, ...variants] = process.argv.slice(2);
const APP = "sh.paseo.debug";
const world = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const { serverId, made: chats, big } = world;
const isTraced = process.env.LABEL.includes("trace");
const isTablet = process.env.LABEL.includes("tablet");
/** Opens a chat. A tablet starts with its sidebar away, so there the app is told to. */
const opening = (workspaceId) =>
  isTablet
    ? { go: { serverId, workspaceId } }
    : { testID: `sidebar-workspace-row-${serverId}:${workspaceId}` };
const deck = (workspaceId) => ({ chat: `workspace-deck-entry-${serverId}:${workspaceId}` });
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
let onCold = () => {};
const answers = new Map();
server.on("connection", (socket) => {
  phone = socket;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello !== undefined) return onHello(performance.now());
    if (message.cold) return onCold(performance.now(), message.cold);
    const answer = answers.get(message.id);
    answers.delete(message.id);
    if (message.error) answer.reject(new Error(message.error));
    else answer.resolve(message.value);
  });
});
let nextId = 1;
const ask = (name, args) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    answers.set(id, { resolve, reject });
    phone.send(JSON.stringify({ id, name, args }));
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 60_000);
  });

/** Processor time each of the app's threads has used, in ms (one tick is 10 ms). */
function threads() {
  const pid = shell(`pidof ${APP}`).trim();
  const used = {};
  for (const line of shell(`cat /proc/${pid}/task/*/stat 2>/dev/null || true`).split("\n")) {
    const match = /^(\d+) \((.*)\) (.*)$/.exec(line);
    if (!match) continue;
    const fields = match[3].split(" ");
    const name = match[1] === pid ? "main" : match[2].replace(/[\d-]+$/, "");
    used[name] = (used[name] ?? 0) + (Number(fields[11]) + Number(fields[12])) * 10;
  }
  return used;
}
/** What the app holds, in MB: the whole, and Android's own parts of it. */
const memoryParts = () => {
  const info = shell(`dumpsys meminfo ${APP}`);
  const mb = (pattern) => Math.round(Number(pattern.exec(info)?.[1] ?? NaN) / 102.4) / 10;
  return {
    memory: mb(/TOTAL PSS:\s+(\d+)/),
    java: mb(/Java Heap:\s+(\d+)/),
    native: mb(/Native Heap:\s+(\d+)/),
    graphics: mb(/Graphics:\s+(\d+)/),
    code: mb(/Code:\s+(\d+)/),
    other: mb(/Private Other:\s+(\d+)/),
    gl: mb(/GL mtrack\s+(\d+)/),
    egl: mb(/EGL mtrack\s+(\d+)/),
  };
};
const memory = () => memoryParts().memory;

const results = [];
const archivable = chats.slice(100, 180);
function record(variant, part, sample) {
  results.push({ variant, part, ...sample });
  const { react, sent, marks, uiFrames, modtimes, beats, lab, waits, ...rest } = sample;
  console.log(
    variant,
    part,
    JSON.stringify({ ...rest, renders: react?.renders, mounts: react?.mounts }),
  );
}
async function launch({ extras = "", isHostAway = false } = {}) {
  shell(`am force-stop ${APP}`);
  await sleep(1500);
  adb("reverse", "tcp:6900", "tcp:6900");
  // It fails when the phone has forgotten the way to the host by itself, which is the same.
  if (isHostAway) (shell("true"), await adbAnyway("reverse", "--remove", "tcp:6812"));
  else adb("reverse", "tcp:6812", hostPort);
  const hello = new Promise((resolve) => (onHello = resolve));
  const cold = new Promise((resolve) => (onCold = (at, detail) => resolve({ at, ...detail })));
  const start = performance.now();
  shell("cmd statusbar collapse");
  shell(`am start -n ${APP}/.MainActivity ${extras}`);
  const helloAt = await Promise.race([hello, sleep(90_000)]);
  if (!helloAt) throw new Error("the app never said hello");
  return { start, helloAt, cold };
}
/** Processor time of the machine the emulator runs on, in ms: by program, and what others took from it. */
function machine() {
  const [, , , , idle, , , , steal] = readFileSync("/proc/stat", "utf8").split("\n")[0].split(/\s+/);
  const used = { idle: Number(idle) * 10, steal: Number(steal) * 10 };
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    let line;
    try {
      line = readFileSync(`/proc/${pid}/stat`, "utf8");
    } catch {
      continue; // it ended meanwhile
    }
    const match = /^\d+ \((.*)\) (.*)$/s.exec(line);
    const fields = match[2].split(" ");
    used[match[1]] = (used[match[1]] ?? 0) + (Number(fields[11]) + Number(fields[12])) * 10;
  }
  return used;
}
/** Processor time inside the phone, in ms: by program, besides the app's own threads. */
function phonePrograms() {
  const used = {};
  for (const line of shell("cat /proc/[0-9]*/stat 2>/dev/null || true").split("\n")) {
    const match = /^\d+ \((.*)\) (.*)$/.exec(line);
    if (!match) continue;
    const fields = match[2].split(" ");
    used[match[1]] = (used[match[1]] ?? 0) + (Number(fields[11]) + Number(fields[12])) * 10;
  }
  return used;
}
/** Processor time of each thread of the emulator, in ms: its cores, its drawing. */
function emulatorThreads() {
  const used = {};
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (!readFileSync(`/proc/${pid}/comm`, "utf8").startsWith("qemu-system")) continue;
      for (const thread of readdirSync(`/proc/${pid}/task`)) {
        const line = readFileSync(`/proc/${pid}/task/${thread}/stat`, "utf8");
        const match = /^\d+ \((.*)\) (.*)$/s.exec(line);
        const fields = match[2].split(" ");
        // "trace": every drawing thread by itself, one is the app's and one is the screen's.
        const name = isTraced && match[1] === "RenderThread" ? `${match[1]}#${thread}` : match[1];
        used[name] = (used[name] ?? 0) + (Number(fields[11]) + Number(fields[12])) * 10;
      }
    } catch {
      // it ended meanwhile
    }
  }
  return used;
}
const usedSince = (before, after) =>
  Object.fromEntries(
    Object.entries(after)
      .map(([name, ms]) => [name, ms - (before[name] ?? 0)])
      .filter(([, ms]) => ms >= 20)
      .sort((a, b) => b[1] - a[1]),
  );
/** The same work every time: how long this machine takes for it now, in ms. */
function yardstick() {
  const start = performance.now();
  let sum = 0;
  for (let n = 0; n < 2e7; n += 1) sum = (sum + n * 7) % 1000003;
  return Math.round((performance.now() - start) * 10) / 10 + (sum < 0 ? 1 : 0);
}
async function measured(variant, part, args) {
  const yard = [yardstick()];
  const phoneBefore = phonePrograms();
  const emulatorBefore = emulatorThreads();
  const machineBefore = machine();
  const before = threads();
  const sample = await ask("measure", args);
  const after = threads();
  const cpu = Object.fromEntries(
    Object.entries(after)
      .map(([name, ms]) => [name, ms - (before[name] ?? 0)])
      .filter(([, ms]) => ms >= 30)
      .sort((a, b) => b[1] - a[1]),
  );
  const host = Object.fromEntries(
    Object.entries(machine())
      .map(([name, ms]) => [name, ms - (machineBefore[name] ?? 0)])
      .filter(([name, ms]) => ms >= 30 || name === "steal"),
  );
  const emulator = usedSince(emulatorBefore, emulatorThreads());
  const inPhone = usedSince(phoneBefore, phonePrograms());
  yard.push(yardstick());
  record(variant, part, { ...sample, cpu, host, emulator, phone: inPhone, yard });
  return sample;
}
let traces = 0;
/** What Android and the emulator do from now on for six seconds, into trace-<n>.*; call the answer to wait for it. */
function traced() {
  const n = (traces += 1);
  const file = `/data/misc/perfetto-traces/${n}.pftrace`;
  const ends = [
    spawn("adb", [
      "shell",
      `perfetto -o ${file} -t 6s -b 64mb -a ${APP} sched gfx view hal am wm binder_driver`,
    ]),
    spawn("bash", [
      "-c",
      `sudo perf record -q -F 299 -p $(pgrep -f qemu-system | head -1) -o /tmp/tap.perf -- sleep 6
       sudo perf report -i /tmp/tap.perf --stdio --sort comm,tid,dso,sym 2>/dev/null | grep -v "^#" | grep -v "^$" | head -70 > ${out}/trace-${n}.perf.txt`,
    ]),
  ].map((child) => new Promise((resolve) => child.on("exit", resolve)));
  return async () => {
    await Promise.all(ends);
    adb("pull", file, `${out}/trace-${n}.pftrace`);
    shell(`rm ${file}`);
    const info = shell(`dumpsys gfxinfo ${APP}`);
    writeFileSync(
      `${out}/trace-${n}.gfx.txt`,
      `${info.slice(info.indexOf("Pipeline=") - 200)}\n${shell(`dumpsys meminfo ${APP} | grep -iE "graphics|gl |total pss"`)}`,
    );
    return n;
  };
}
async function attempt(variant, part, run) {
  try {
    await run();
  } catch (error) {
    console.log(variant, part, "FAILED", error.message.slice(0, 600));
    writeFileSync(
      `${out}/${variant}-${part}.png`,
      execFileSync("adb", ["exec-out", "screencap", "-p"]),
    );
  }
}

const FILES = `/data/data/${APP}/files`;
/** Samples the JS thread while `run` goes, into <variant>-<part>.cpuprofile. Only for prof variants: it slows the app. */
async function sampled(variant, part, run) {
  shell(`mkdir -p ${FILES}; touch ${FILES}/profile-on; chmod 777 ${FILES} ${FILES}/profile-on`);
  await sleep(300);
  await run();
  shell(`touch ${FILES}/profile-dump; chmod 777 ${FILES}/profile-dump`);
  await sleep(5000);
  adb("pull", `${FILES}/profile.json`, `${out}/${variant}-${part}.cpuprofile`);
}

const NDK = execFileSync("bash", ["-c", 'ls -d "$ANDROID_HOME"/ndk/* | sort -V | tail -1'], {
  encoding: "utf8",
}).trim();
/** Samples the native code of one thread while `run` goes, into <variant>-<part>.folded.txt. */
async function sampledNative(variant, part, run, thread = "mqt_v_js") {
  const tool = "/data/local/tmp/simpleperf";
  adb("push", `${NDK}/simpleperf/bin/android/x86_64/simpleperf`, tool);
  shell(`chmod 755 ${tool}`);
  const pid = shell(`pidof ${APP}`).trim();
  const tid =
    thread === pid ? pid : shell(`grep -l ${thread} /proc/${pid}/task/*/comm`).trim().split("/")[4];
  const data = `/data/local/tmp/${part}.data`;
  const recording = spawn(
    "adb",
    [
      "shell",
      `${tool} record -t ${tid} -e cpu-clock -f 1000 --call-graph dwarf --duration 12 -o ${data}`,
    ],
    { stdio: "inherit" },
  );
  const ended = new Promise((resolve) => recording.on("exit", resolve));
  await sleep(2500);
  await run();
  await ended;
  const local = `${out}/${variant}-${part}.data`;
  adb("pull", data, local);
  const symbols = `/tmp/symbols-${variant}-${part}`;
  execFileSync("mkdir", ["-p", symbols]);
  const python = (script, ...args) =>
    execFileSync("python3", [`${NDK}/simpleperf/${script}`, "-i", local, ...args], {
      cwd: symbols,
      encoding: "utf8",
      maxBuffer: 1 << 29,
    });
  python("binary_cache_builder.py", "-lib", "/tmp/apk/symbols");
  const folded = python("stackcollapse.py", "--symfs", `${symbols}/binary_cache`);
  writeFileSync(`${out}/${variant}-${part}.folded.txt`, folded);
}

/**
 * What Android draws at a start and on the Board, the first and the second time in one app. A picture that is slow only
 * the first time is Android building its drawing programs. A phone keeps those on disk; this emulator's GL cannot, its
 * Vulkan can.
 */
/** The finger on the text box at set times after a chat is opened. */
async function tapSession(variant, drawer) {
  shell("settings put system show_touches 1");
  const home = chats[3];
  // The first rows of the sidebar are always built.
  let unopened = 4;
  const tapAfter = (part, chat, delay, how) =>
    attempt(variant, part, async () => {
      if (how === "row") await drawer();
      const recording = spawn("adb", [
        "shell",
        "screenrecord",
        "--time-limit",
        "6",
        "/sdcard/tap.mp4",
      ]);
      const ended = new Promise((resolve) => recording.on("exit", resolve));
      await sleep(1000);
      shell("logcat -c");
      const { workspaceId } = chat;
      const traced = ask("tapTrace", {
        ...deck(workspaceId),
        ...(how === "row" ? opening(workspaceId) : { go: { serverId, workspaceId } }),
        ms: 4000,
      });
      // A miss here is a result, not a crash of the run.
      traced.catch(() => {});
      await sleep(delay);
      const [before, after] = shell("date +%s%3N; input tap 280 1070; date +%s%3N")
        .trim()
        .split(/\s+/)
        .map(Number);
      const { start, log } = await traced;
      const isKeyboardUp = shell("dumpsys input_method").includes("mInputShown=true");
      const keyboard = shell("logcat -d -s ImeTracker:I ReactNativeJS:V").split("\n").slice(-12);
      await ended;
      const film = `${out}/${variant}-${part}-${delay}-${isKeyboardUp ? "ok" : "MISSED"}-${Date.now()}.mp4`;
      adb("pull", "/sdcard/tap.mp4", film);
      record(variant, part, {
        delay,
        tapped: [before - start, after - start],
        isKeyboardUp,
        log,
        keyboard,
      });
      if (isKeyboardUp) shell("input keyevent BACK");
      await sleep(800);
      await ask("go", { serverId, workspaceId: home.workspaceId });
      await sleep(2500);
    });
  for (const how of ["row"])
    for (const delay of [0, 150, 300, 500, 700, 900, 1200, 1800]) {
      if (delay === 0) {
        shell(`am force-stop ${APP}; find ${FILES} -name 'paseo*.db*' -delete`);
        await launch();
        // The rest of the sidebar's rows come 10 s after a start.
        await sleep(16_000);
        await ask("go", { serverId, workspaceId: home.workspaceId });
        await sleep(3000);
      }
      if (how === "go") {
        // The long chat with nothing of it on the phone, as at the misses of phonebootsoon1typing.
        shell(`am force-stop ${APP}; find ${FILES} -name 'paseo*.db*' -delete`);
        await launch();
        await sleep(9000);
        await tapAfter("long-first", big, delay, how);
        await tapAfter("long-again", big, delay, how);
      }
      await tapAfter(`short-first-${how}`, chats[unopened++], delay, how);
    }
}
async function drawSession(variant, { measure, drawer }) {
  console.log(
    shell("dumpsys SurfaceFlinger | grep -m3 -iE 'GLES|vulkan|program_binary' || true").slice(
      0,
      300,
    ),
  );
  for (const pipeline of ["skiagl", "skiavk"]) {
    shell(`setprop debug.hwui.renderer ${pipeline}`);
    await attempt(variant, `boot-${pipeline}-first`, async () => {
      await bootOnce(null);
      console.log(
        variant,
        pipeline,
        shell(`dumpsys gfxinfo ${APP} | grep -i pipeline || true`).trim(),
      );
    });
    for (let time = 0; time < 4; time += 1)
      await attempt(variant, `boot-${pipeline}`, async () =>
        record(variant, `boot-${pipeline}`, await bootOnce(null)),
      );
    console.log(
      shell(
        `find /data/data/${APP} /data/user_de/0/${APP} -iname '*shader*' -exec ls -la {} + || true`,
      ),
    );
    const open = async (part) => {
      await drawer();
      shell(`dumpsys gfxinfo ${APP} reset`);
      const sample = await measure(part, {
        testID: "sidebar-board",
        until: { testID: "board-screen" },
      });
      const info = shell(`dumpsys gfxinfo ${APP}`);
      const slow = /90th percentile: (\d+)/.exec(info)?.[1];
      console.log(variant, part, "slow", slow, "drawn", Math.round(sample.drawn));
      await sleep(1500);
      shell("input keyevent BACK");
      await sleep(2500);
    };
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, `board-${pipeline}`, async () => {
        await launch();
        await sleep(6000);
        await open(`board-${pipeline}-1st`);
        await open(`board-${pipeline}-2nd`);
        await open(`board-${pipeline}-3rd`);
      });
  }
  shell("setprop debug.hwui.renderer skiagl");
  await attempt(variant, "board-draw", async () => {
    await launch();
    await sleep(6000);
    await drawer();
    await sampledNative(
      variant,
      "board-draw",
      () => measure("board", { testID: "sidebar-board", until: { testID: "board-screen" } }),
      "RenderThread",
    );
  });
}

/** The Board and Needs you again and again in one app: from the second time on Android has its drawing programs. */
async function againSession(variant, { measure, drawer }) {
  for (const [part, testID, until] of [
    ["board", "sidebar-board", "board-screen"],
    ["needs-you", "sidebar-project-chip-needs-you", "needs-you-chat-"],
  ]) {
    const leave = async () => {
      await sleep(1500);
      shell("input keyevent BACK");
      await sleep(2500);
    };
    const open = async (time) => {
      await drawer();
      await measure(`${part}-${time}`, { testID, until: { testID: until } });
      await leave();
    };
    for (let start = 0; start < 2; start += 1)
      await attempt(variant, part, async () => {
        await launch();
        await sleep(6000);
        for (const time of ["1st", "2nd", "3rd", "4th"]) await open(time);
        for (let film = 0; film < 3; film += 1) {
          await drawer();
          const recording = spawn("adb", [
            "shell",
            "screenrecord --time-limit 5 /sdcard/again.mp4",
          ]);
          const ended = new Promise((resolve) => recording.on("exit", resolve));
          await sleep(1500);
          await ask("press", { testID });
          await ended;
          adb("pull", "/sdcard/again.mp4", `${out}/${variant}-film-${part}-${Date.now()}.mp4`);
          await leave();
        }
      });
    if (!variant.startsWith("prof")) continue;
    await attempt(variant, `${part}-profile`, async () => {
      await drawer();
      await sampled(variant, part, async () => {
        await ask("press", { testID });
        await sleep(2500);
      });
      await leave();
      await drawer();
      await sampledNative(variant, `${part}-draw`, () => ask("press", { testID }), "RenderThread");
      await leave();
      await drawer();
      const main = shell(`pidof ${APP}`).trim();
      await sampledNative(variant, `${part}-main`, () => ask("press", { testID }), main);
      await leave();
    });
  }
}

async function session(variant, count) {
  roundTrip = Number(/-(\d+)$/.exec(variant)?.[1] ?? 0);
  if (/warm|claim/.test(process.env.LABEL) && variant.endsWith("-empty")) {
    shell(`pm uninstall ${APP} || true`);
    adb("install", "-g", `/tmp/apk/${variant}.apk`);
    if (process.env.LABEL.includes("methods")) {
      await methodTraces(variant, APP);
      shell(`pm uninstall ${APP} || true`);
      adb("install", "/tmp/apk/expo.apk");
      await methodTraces("expo", "lab.expo");
      shell("pm uninstall lab.expo || true");
      return;
    }
    if (!process.env.LABEL.includes("floors")) return plainStarts(variant, APP);
    // The three least starts, on one machine and compiled the way a phone does it at an install.
    const compile = (app) => shell(`cmd package compile -r install -f ${app} 2>&1 || true`);
    compile(APP);
    await plainStarts(variant, APP);
    shell(`pm uninstall ${APP}; pm uninstall lab.expo; pm uninstall lab.blank`);
    for (const name of ["expo", "blank"]) {
      adb("install", `/tmp/apk/${name}.apk`);
      compile(`lab.${name}`);
      await plainStarts(name, `lab.${name}`);
      shell(`pm uninstall lab.${name}`);
    }
    return;
  }
  // Off first: a lower version number does not install over a higher one, and two apps must not share saved data.
  shell(`pm uninstall ${APP} || true`);
  const installStart = performance.now();
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  if (process.env.LABEL.includes("ahead")) {
    const installed = performance.now() - installStart;
    console.log(shell(`getprop | grep -i -E "dexopt|dex2oat|usejit"; dumpsys package ${APP} | grep -i -E "flags=|debuggable" || true`));
    // This emulator compiles nothing at an install. A phone does, for this reason and with this answer.
    const start = performance.now();
    console.log(shell(`cmd package compile -r install -f ${APP} 2>&1 || true`));
    console.log(variant, "the phone's own work at an install took", Math.round(performance.now() - start));
    compiledState(variant, APP, installed);
    console.log(shell("du -ak /data/dalvik-cache/x86_64 2>/dev/null | grep -i paseo || true"));
  }
  shell(`pm clear ${APP}`);
  shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS || true`);
  await launch();
  await sleep(4000);
  await ask("addHost", { serverId, endpoint: "localhost:6812" });
  const pairedAt = performance.now();
  await sleep(6000);
  const home = chats[3];
  await ask("go", { serverId, workspaceId: home.workspaceId });
  await sleep(8000);
  writeFileSync(`${out}/${variant}-home.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  if (process.env.LABEL.includes("pushproof")) return proofSession(variant);
  if (/pushready|pushalive/.test(process.env.LABEL)) return readySession(variant);

  if (process.env.LABEL.includes("methods")) {
    for (let time = 0; time < 4; time += 1)
      await attempt(variant, "boot", async () => record(variant, "boot", await bootOnce(null)));
    if (!variant.includes("-")) await methodTraces(variant, APP);
    return;
  }
  if (process.env.LABEL.includes("ahead")) return aheadSession(variant);
  if (process.env.LABEL.includes("warm")) return warmSession(variant);
  if (process.env.LABEL.includes("boot") && !/typing|draw|again/.test(process.env.LABEL))
    return bootSession(variant);

  if (!/draw|again|tapsoon|reply|stillmem|far/.test(process.env.LABEL))
    await attempt(variant, "cold", async () => {
      for (let time = 0; time < (count ? 1 : 3); time += 1) {
        const { start, helloAt, cold } = await launch();
        const seen = await Promise.race([cold, sleep(60_000)]);
        if (!seen) throw new Error("no chat after a cold start");
        await sleep(5000);
        record(variant, "cold", {
          hello: helloAt - start,
          drawn: seen.at - start,
          sinceLoad: seen.sinceLoad,
          react: seen.react,
          cpu: Object.fromEntries(Object.entries(threads()).filter(([, ms]) => ms >= 100)),
          memory: memory(),
        });
      }
    });

  if (count)
    await attempt(variant, "cold-profile", () =>
      sampled(variant, "cold", async () => {
        const { cold } = await launch();
        await Promise.race([cold, sleep(60_000)]);
        await sleep(500);
      }),
    );

  const measure = (part, args) => measured(variant, part, { ...args, count });
  const drawer = async () => {
    if (process.env.LABEL.includes("tablet")) return; // the sidebar is always there
    await ask("press", { testID: "menu-button" });
    await sleep(1200);
    await ask("quiet", { ms: 500 });
  };
  if (process.env.LABEL.includes("tapsoon")) return tapSession(variant, drawer);
  if (process.env.LABEL.includes("draw")) return drawSession(variant, { measure, drawer });
  if (process.env.LABEL.includes("again")) return againSession(variant, { measure, drawer });
  const rowOf = (id) => id.slice(`sidebar-workspace-row-${serverId}:`.length);
  if (process.env.LABEL.includes("typing")) {
    const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
    const letters = process.env.LABEL.includes("reply") ? "thequickbrownfoxjumpsoverthelazyd" : "thequickbrownfox";
    let pictures = 0;
    // A tap on a word it does not know opens a menu that takes the letters.
    shell("settings put secure spell_checker_enabled 0");
    const type = (part, workspaceId, pause = 0) =>
      attempt(variant, part, async () => {
        await ask("go", { serverId, workspaceId });
        const isSoon = process.env.LABEL.includes("soon");
        await sleep(isSoon ? 700 : 5000);
        if (part.includes("plain")) await ask("floor", { kind: "input" });
        // By place on the screen: a kept chat behind this one has a view with the same name.
        shell("input tap 280 1070");
        await sleep(isSoon ? 700 : 2500);
        if (!shell("dumpsys input_method").includes("mInputShown=true"))
          throw new Error("the box has no focus");
        shell(`logcat -c; dumpsys gfxinfo ${APP} reset`);
        const before = threads();
        const typing = ask("typed", {
          ms: process.env.LABEL.includes("quiet") ? 8000 : process.env.LABEL.includes("reply") ? 9500 : 15_000,
          count,
        });
        const start = performance.now();
        for (const letter of letters) {
          shell(`input text ${letter}`);
          await sleep(pause);
        }
        const took = performance.now() - start;
        const js = await typing;
        const after = threads();
        const info = shell(`dumpsys gfxinfo ${APP}`);
        const read = (label) => Number(new RegExp(`${label}: (\\d+)`).exec(info)?.[1] ?? NaN);
        const cpu = Object.fromEntries(
          Object.entries(after)
            .map(([name, ms]) => [name, ms - (before[name] ?? 0)])
            .filter(([, ms]) => ms >= 30),
        );
        const frames = {
          all: read("Total frames rendered"),
          p50: read("50th percentile"),
          p90: read("90th percentile"),
          p99: read("99th percentile"),
        };
        // Only an app built with boot/patch.mjs writes these.
        const shown = [
          ...shell("logcat -d -s SPEEDLETTER:I").matchAll(/SPEEDLETTER\s*: (\d+)/g),
        ].map((match) => Number(match[1]));
        // Where the cursor stands, as Android knows it: draws say nothing, a streaming chat draws by itself.
        const cursor = [...shell("dumpsys input_method").matchAll(/mCursorSelEnd=(\d+)/g)].map(
          (match) => Number(match[1]),
        );
        const picture = execFileSync("adb", ["exec-out", "screencap", "-p"]);
        writeFileSync(`${out}/${variant}-${part}-${pictures++}.png`, picture);
        if (!cursor.includes(letters.length))
          throw new Error(
            `cursor at ${cursor.join("/") || "unknown"}: the letters did not land (${js.commits} draws)`,
          );
        record(variant, part, { took, js, frames, cpu, letters: shown });
        const { react, ...plain } = js;
        console.log(
          variant,
          part,
          JSON.stringify({ took, js: plain, frames, cpu, letters: shown }),
        );
        if (variant.startsWith("prof")) {
          await sampled(variant, `profile-${part}`, async () => {
            for (const letter of letters) shell(`input text ${letter}`);
            await sleep(6000);
          });
        }
        // Empty the box, or the next round types into a longer and longer draft.
        shell("input keycombination 113 29");
        shell("input keyevent 67");
        await sleep(1000);
        shell("input keyevent BACK");
        await sleep(1000);
        if (part.includes("plain")) await ask("clearFloor");
      });
    if (process.env.LABEL.includes("floor")) {
      await type("type-plain-paced", big.workspaceId, 150);
      await type("type-long-paced", big.workspaceId, 150);
      await type("type-plain-paced", big.workspaceId, 150);
      await type("type-long-paced", big.workspaceId, 150);
    }
    // Two chats of the project with the many changes, in turn, so that each opening loads its first screen again.
    if (process.env.LABEL.includes("soon")) {
      for (let time = 0; time < 3; time += 1) {
        await ask("go", { serverId, workspaceId: home.workspaceId });
        await sleep(3000);
        await type("type-soon", big.workspaceId, 150);
      }
      return;
    }
    const isReplyOnly = process.env.LABEL.includes("reply");
    if (!isReplyOnly) await type("type-idle", home.workspaceId);
    if (!isReplyOnly) await type("type-long", big.workspaceId);
    // A fast typist: about four letters a second.
    if (process.env.LABEL.includes("pace") && !isReplyOnly)
      await type("type-long-paced", big.workspaceId, 150);
    const client = new DaemonClient({
      url: "ws://127.0.0.1:6812/ws",
      clientId: `speed-${Date.now()}`,
      clientType: "cli",
      appVersion: "0.99.0",
      reconnect: { enabled: false },
    });
    await client.connect();
    // "long": one reply of so many lines, to which more lines come while he types.
    if (process.env.LABEL.includes("long")) {
      const parts = [
        ["reply-none", null],
        ["reply-20", "one reply of 10 lines"],
        ["reply-400", "one reply of 400 lines"],
        ["reply-code-400", "one reply of 400 code lines"],
      ];
      // "blocks": the other blocks that can grow without an end.
      if (process.env.LABEL.includes("blocks"))
        parts.splice(
          2,
          2,
          ["reply-list-20", "one reply of 10 list items"],
          ["reply-list-400", "one reply of 400 list items"],
          ["reply-table-20", "one reply of 10 table rows"],
          ["reply-table-100", "one reply of 100 table rows"],
        );
      for (let time = 0; time < 3; time += 1)
        for (const [at, [part, prompt]] of parts.entries()) {
          const { agentId, workspaceId } = world.streams[at % world.streams.length];
          if (prompt) {
            await client.sendAgentMessage(agentId, `Write ${prompt}`);
            // The app shows a lump bit by bit.
            await sleep(4000);
          }
          await type(part, workspaceId, 150);
          await client.cancelAgent(agentId).catch(() => {});
          await sleep(1500);
        }
      await client.close();
      return;
    }
    try {
      await Promise.all(
        world.streaming.map((id) => client.sendAgentMessage(id, "Keep going until I stop you.")),
      );
      // "reply": only the chat with a reply coming in, many letters, for a difference of a few ms.
      if (isReplyOnly) {
        for (let time = 0; time < 5; time += 1)
          await type("type-in-stream-paced", world.streams[0].workspaceId, 150);
        return;
      }
      await type("type-streams", chats[7].workspaceId);
      await type("type-in-stream", world.streams[0].workspaceId);
      if (process.env.LABEL.includes("pace"))
        await type("type-in-stream-paced", world.streams[0].workspaceId, 150);
    } finally {
      await Promise.all(world.streaming.map((id) => client.cancelAgent(id).catch(() => {})));
      await client.close();
    }
    return;
  }
  if (process.env.LABEL.includes("next")) {
    const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
    const client = new DaemonClient({
      url: "ws://127.0.0.1:6812/ws",
      clientId: `speed-${Date.now()}`,
      clientType: "cli",
      appVersion: "0.99.0",
      reconnect: { enabled: false },
    });
    await client.connect();
    const finish = async ({ agentId }) => {
      await client.sendAgentMessage(agentId, "Start.");
      await client.waitForFinish(agentId, 60_000);
      await sleep(1500);
    };
    const waits = async ({ agentId }) => {
      const page = await client.fetchAgents({ page: { limit: 200 } });
      const found = page.entries.find(({ agent }) => agent.id === agentId);
      return found ? Boolean(found.agent.requiresAttention) : "not in the first 200";
    };
    const onDeck = async () => (await ask("ids", { prefix: "workspace-deck-entry-" })).length;
    const row = ({ workspaceId }) => `sidebar-workspace-row-${serverId}:${workspaceId}`;
    const open = (part, chat) =>
      measure(part, { testID: row(chat), until: deck(chat.workspaceId) });
    await drawer();
    const shownRows = await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` });
    const listed = new Set(shownRows.map(rowOf));
    const pool = chats.filter((chat) => listed.has(chat.workspaceId) && chat !== home);
    // A chat that ran moves up in its project, and the project hides the ones below its first few.
    const listedOne = async (visited) => {
      const now = new Set(
        (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf),
      );
      const found = visited.find((chat) => now.has(chat.workspaceId));
      if (!found) throw new Error("none of these chats is in the list");
      return found;
    };
    const used = new Set();
    const visited = pool.slice(20, 28);
    for (const chat of visited) {
      await ask("go", { serverId, workspaceId: chat.workspaceId });
      await sleep(3000);
    }
    try {
      for (let time = 0; time < 4; time += 1) {
        const [a, b, c, d, e] = pool.slice(time * 5);
        for (const chat of [a, b, c, d, e]) {
          await ask("go", { serverId, workspaceId: chat.workspaceId });
          await sleep(3000);
          visited.push(chat);
        }
        // Not on the deck any more, and never the guess.
        const others = visited.filter((chat) => ![a, b, d, e].includes(chat) && !used.has(chat));
        await finish(a);
        await attempt(variant, "list-open", async () => {
          const small = memory();
          const before = threads();
          await drawer();
          await sleep(4000);
          const after = threads();
          const cpu = Object.fromEntries(
            Object.entries(after)
              .map(([name, ms]) => [name, ms - (before[name] ?? 0)])
              .filter(([, ms]) => ms >= 30),
          );
          record(variant, "list-open", { cpu, grew: memory() - small, onDeck: await onDeck() });
          console.log(variant, "the guess still waits for him:", await waits(a));
        });
        if (time === 3) {
          // Pictures only: taking them slows the app.
          await attempt(variant, "pictures", async () => {
            const opened = ask("measure", { testID: row(a), until: deck(a.workspaceId) });
            for (let shot = 0; shot < 4; shot += 1) {
              await sleep(60);
              const picture = execFileSync("adb", ["exec-out", "screencap", "-p"]);
              writeFileSync(`${out}/${variant}-reveal-${shot}.png`, picture);
            }
            await opened;
            await sleep(2500);
            console.log(variant, "once opened it still waits:", await waits(a));
          });
          return;
        }
        await attempt(variant, "open-guessed", () => open("open-guessed", a));
        await sleep(2500);
        await finish(b);
        await attempt(variant, "open-other", async () => {
          await drawer();
          await sleep(4000);
          const chat = await listedOne(others);
          used.add(chat);
          await open("open-other", chat);
        });
        await sleep(2500);
        await finish(d);
        await attempt(variant, "open-while-building", async () => {
          await ask("press", { testID: "menu-button" });
          await sleep(900 + time * 120);
          const chat = await listedOne(others.filter((other) => !used.has(other)));
          used.add(chat);
          await open("open-while-building", chat);
        });
        await sleep(2500);
      }
    } finally {
      await client.close();
    }
    return;
  }
  // The Board and Needs you, timed and on film: what Android draws, and when the last picture is there.
  if (process.env.LABEL.includes("board")) {
    for (const [part, testID, until] of [
      ["board", "sidebar-board", "board-screen"],
      ["needs-you", "sidebar-project-chip-needs-you", "needs-you-chat-"],
    ])
      for (let time = 0; time < 4; time += 1)
        await attempt(variant, part, async () => {
          await launch();
          await sleep(6000);
          await drawer();
          if (time < 2) {
            shell(`dumpsys gfxinfo ${APP} reset`);
            const sample = await measure(part, { testID, until: { testID: until } });
            const info = shell(`dumpsys gfxinfo ${APP}`);
            const read = (label) => Number(new RegExp(`${label}: (\\d+)`).exec(info)?.[1] ?? NaN);
            console.log(
              variant,
              part,
              "pictures",
              read("Total frames rendered"),
              "typical",
              read("50th percentile"),
              "slow",
              read("90th percentile"),
              "drawn",
              Math.round(sample.drawn),
            );
            if (time === 0)
              writeFileSync(
                `${out}/${variant}-${part}.png`,
                execFileSync("adb", ["exec-out", "screencap", "-p"]),
              );
            return;
          }
          const film = spawn("adb", [
            "shell",
            "screenrecord",
            "--time-limit",
            "9",
            "/sdcard/board.mp4",
          ]);
          const ended = new Promise((resolve) => film.on("exit", resolve));
          await sleep(1500);
          await ask("press", { testID });
          await ended;
          adb("pull", "/sdcard/board.mp4", `${out}/${variant}-film-${part}-${Date.now()}.mp4`);
        });
    return;
  }
  // Changes while an agent works: files change shortly before the tap. And what the work ahead costs a scroll.
  if (process.env.LABEL.includes("work")) {
    const src = execFileSync("bash", ["-c", "ls -d /tmp/speed-projects/*/src/mod29.ts"], {
      encoding: "utf8",
    })
      .trim()
      .replace("mod29.ts", "");
    const edit = (file, from, to) =>
      writeFileSync(
        `${src}${file}`,
        readFileSync(`${src}${file}`, "utf8").replace(from, () => to),
      );
    await ask("go", { serverId, workspaceId: big.workspaceId });
    await sleep(8000);
    const longer = (file) => (n) => {
      const line = `export const added_${variant}_${n}_${Date.now()} = 1;\n`;
      return { file, from: /^/, to: line, undo: () => edit(file, line, "") };
    };
    const WIDE = "#".repeat(30);
    const cases = [
      // An agent edits another file, the first file, or the first file without changing how many lines did.
      ["other", longer("mod29.ts"), 3000],
      ["first", longer("mod0.ts"), 3000],
      [
        "same",
        () => ({
          file: "mod0.ts",
          from: '"new"',
          to: `"n${WIDE}w"`,
          undo: () => edit("mod0.ts", `"n${WIDE}w"`, '"new"'),
        }),
        3000,
      ],
      ["just-now", longer("mod0.ts"), 100],
      ["quiet", null, 3000],
    ];
    const root = src.replace("/src/", "");
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const shortFiles = (count) => () => {
      const files = Array.from({ length: count }, (_, n) => `${src}a${10 + n}.ts`);
      for (const file of files)
        writeFileSync(file, "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
      return () => files.forEach((file) => rmSync(file));
    };
    // The first screen holds more than one file, or the project has no remote.
    if (process.env.LABEL.includes("short"))
      cases.splice(
        0,
        cases.length,
        ["one-short", null, 3000, shortFiles(1)],
        ["all-short", null, 3000, shortFiles(12)],
        [
          "no-remote",
          null,
          3000,
          () => {
            const url = git("remote", "get-url", "origin");
            git("remote", "remove", "origin");
            return () => {
              git("remote", "add", "origin", url);
              git("fetch", "--quiet", "origin");
            };
          },
        ],
        ["quiet", null, 3000],
      );
    for (const [name, change, ahead, prepare] of cases)
      for (let time = 0; time < 2; time += 1)
        await attempt(variant, `changes-${name}`, async () => {
          const restore = prepare?.();
          // The host waits a second after a change before it looks.
          if (prepare) await sleep(4000);
          await launch();
          await sleep(9000);
          const film = spawn("adb", [
            "shell",
            "screenrecord",
            "--time-limit",
            "9",
            "/sdcard/changes.mp4",
          ]);
          const ended = new Promise((resolve) => film.on("exit", resolve));
          await sleep(1500);
          const made = change?.(time);
          if (made) edit(made.file, made.from, made.to);
          await sleep(ahead);
          await ask("press", { testID: "workspace-explorer-toggle" });
          await ended;
          adb(
            "pull",
            "/sdcard/changes.mp4",
            `${out}/${variant}.${name}-film-changes-${Date.now()}.mp4`,
          );
          made?.undo();
          restore?.();
        });
    if (process.env.LABEL.includes("short")) return;
    // Fingers from 1 to 3 s after a chat opens, which is when the first file is fetched and drawn.
    for (let time = 0; time < 4; time += 1)
      await attempt(variant, "scroll-after-open", async () => {
        await ask("go", { serverId, workspaceId: chats[7].workspaceId });
        await sleep(4000);
        await ask("go", { serverId, workspaceId: big.workspaceId });
        await sleep(1000);
        shell(`dumpsys gfxinfo ${APP} reset`);
        const before = threads();
        const js = ask("typed", { ms: 2500 });
        for (let swipe = 0; swipe < 6; swipe += 1) shell("input swipe 250 350 250 850 250");
        const seen = await js;
        const after = threads();
        const info = shell(`dumpsys gfxinfo ${APP}`);
        const read = (pattern) => Number(pattern.exec(info)?.[1] ?? NaN);
        record(variant, "scroll-after-open", {
          pictures: read(/Total frames rendered: (\d+)/),
          janky: read(/Janky frames: \d+ \(([\d.]+)%\)/),
          p50: read(/50th percentile: (\d+)/),
          p90: read(/90th percentile: (\d+)/),
          p95: read(/95th percentile: (\d+)/),
          jsLate: seen.late,
          jsWorst: Math.round(seen.worst),
          cpu: Object.fromEntries(
            Object.entries(after)
              .map(([thread, ms]) => [thread, ms - (before[thread] ?? 0)])
              .filter(([, ms]) => ms >= 30),
          ),
        });
      });
    return;
  }
  if (process.env.LABEL.includes("arrive")) {
    // Its project is the one with the 30 changed files.
    await ask("go", { serverId, workspaceId: big.workspaceId });
    await sleep(8000);
    for (let time = 0; time < (process.env.LABEL.includes("film") ? 1 : 4); time += 1)
      await attempt(variant, "changes", async () => {
        await launch();
        await sleep(6000);
        await measure("changes", { testID: "workspace-explorer-toggle", until: { diff: true } });
        record(variant, "memory-changes", memoryParts());
        if (time > 0) return;
        writeFileSync(
          `${out}/${variant}-changes.png`,
          execFileSync("adb", ["exec-out", "screencap", "-p"]),
        );
      });
    for (let time = 0; time < (process.env.LABEL.includes("film") ? 4 : 0); time += 1)
      await attempt(variant, "changes-film", async () => {
        await launch();
        await sleep(6000);
        const film = spawn("adb", [
          "shell",
          "screenrecord",
          "--time-limit",
          "9",
          "/sdcard/changes.mp4",
        ]);
        const ended = new Promise((resolve) => film.on("exit", resolve));
        await sleep(1500);
        await ask("press", { testID: "workspace-explorer-toggle" });
        await ended;
        adb("pull", "/sdcard/changes.mp4", `${out}/${variant}-film-changes-${Date.now()}.mp4`);
      });
    if (count)
      await attempt(variant, "changes-profile", async () => {
        await launch();
        await sleep(6000);
        await sampled(variant, "changes", () =>
          ask("measure", {
            testID: "workspace-explorer-toggle",
            until: { diff: true },
            count: false,
          }),
        );
      });
    return;
  }
  // Real fingers: the driver's own press never sends touch events.
  if (process.env.LABEL.includes("touch")) {
    const scale = 210 / 160;
    const built = async () =>
      (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).length;
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, "first-tap", async () => {
        await launch();
        await sleep(4500);
        await drawer();
        const before = await built();
        const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(
          rowOf,
        );
        const target = rows.filter((id) => id !== home.workspaceId).at(2 + time);
        const box = await ask("where", { testID: `sidebar-workspace-row-${serverId}:${target}` });
        const at = `${Math.round((box.x + box.width / 3) * scale)} ${Math.round((box.y + box.height / 2) * scale)}`;
        const open = measure("first-tap", { until: deck(target) });
        await sleep(200);
        shell(`input tap ${at}`);
        await open;
        console.log(variant, "tap: rows before", before, "after", await built());
      });
    // How long he looks at the open list before he flings it.
    for (const looks of [0, 300, 1000])
      await attempt(variant, "fling", async () => {
        await launch();
        await sleep(4500);
        await drawer();
        await sleep(looks);
        shell("input swipe 200 950 200 250 90");
        const image = execFileSync("adb", ["exec-out", "screencap", "-p"]);
        writeFileSync(`${out}/${variant}-fling-${looks}.png`, image);
        const soon = await built();
        await sleep(6000);
        console.log(
          variant,
          "fling after",
          looks,
          "ms: rows just after",
          soon,
          "6 s later",
          await built(),
        );
      });
    return;
  }
  if (process.env.LABEL.includes("whenback")) {
    // Back to a kept or saved chat, tapped at set moments after the chat with the changed files opened.
    // The list builds only the rows on screen, so the chat to go back to is one of those.
    await drawer();
    const known = new Set(chats.map((chat) => chat.workspaceId));
    const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
    const back = { workspaceId: rows.filter((id) => known.has(id) && id !== home.workspaceId)[2] };
    if (!back.workspaceId) throw new Error(`no row to go back to among ${rows.length}`);
    await ask("press", opening(back.workspaceId));
    await sleep(6000);
    // "built": only once what is kept ready is there, many times.
    const isBuilt = process.env.LABEL.includes("built");
    if (count) {
      // Where the thread's time goes in a tap back: three taps in one profile.
      await sampled(variant, "whenback", async () => {
        for (let time = 0; time < 3; time += 1) {
          await ask("go", { serverId, workspaceId: big.workspaceId });
          await sleep(3600);
          await ask("press", { testID: "menu-button" });
          await sleep(700);
          await ask("measure", {
            ...opening(back.workspaceId),
            until: deck(back.workspaceId),
            count: false,
          });
          await sleep(3500);
        }
      });
    }
    for (let delay = isBuilt ? 3200 : 0; delay <= 4000; delay += 400)
      for (let time = 0; time < (isBuilt ? 5 : 2); time += 1)
        await attempt(variant, `when-${delay}`, async () => {
          await ask("go", { serverId, workspaceId: big.workspaceId });
          await sleep(delay);
          const traceEnd = isTraced ? traced() : null;
          await ask("press", { testID: "menu-button" });
          await sleep(700);
          await measure(`when-${delay}`, {
            ...opening(back.workspaceId),
            until: deck(back.workspaceId),
          });
          if (traceEnd) results.at(-1).trace = await traceEnd();
          // The chat he went back to has settled, whatever the tap started.
          await sleep(3500);
        });
    return;
  }
  const opened = [];
  if (process.env.LABEL.includes("news")) {
    // Each chat gets one message on the host after the phone last had it. The clock stops on its words.
    const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
    const client = new DaemonClient({
      url: "ws://127.0.0.1:6812/ws",
      clientId: `news-${Date.now()}`,
      clientType: "cli",
      appVersion: "0.99.0",
      reconnect: { enabled: false },
    });
    await client.connect();
    const byWorkspace = new Map(chats.map((chat) => [chat.workspaceId, chat]));
    const openWithNews = async (part, workspaceId, pause) => {
      await drawer();
      const news = `News${Date.now()}`;
      const { agentId } = byWorkspace.get(workspaceId);
      await client.sendAgentMessage(agentId, `${news}: emit 1 coalesced agent stream updates`);
      await client.waitForFinish(agentId, 60_000);
      await sleep(pause);
      await measure(part, { ...opening(workspaceId), until: { ...deck(workspaceId), news } });
    };
    // The app has read ahead what it wants to by now.
    await sleep(25_000);
    await drawer();
    const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
    // The list builds only the rows near the screen, and home may not be one of them.
    await ask("go", { serverId, workspaceId: home.workspaceId });
    await sleep(3000);
    console.log(variant, "rows built", rows.length);
    const targets = rows.filter((id) => byWorkspace.has(id) && id !== home.workspaceId).slice(0, 6);
    const road = (part, pause, ids) =>
      ids.reduce(
        (before, id) =>
          before.then(() => attempt(variant, part, () => openWithNews(part, id, pause))),
        Promise.resolve(),
      );
    record(variant, "carried", { ...carried });
    // "tap": the app a minute in the background, the message, then the tap on its notification.
    const isTap = process.env.LABEL.includes("tap");
    if (isTap) {
      for (const workspaceId of targets.slice(0, 4)) {
        await ask("go", { serverId, workspaceId });
        await sleep(3500);
      }
      await ask("go", { serverId, workspaceId: home.workspaceId });
      await sleep(3000);
      if (process.env.LABEL.includes("paths")) {
        // The same chat with nothing new, by every way in: is it the way or the time in the background?
        const byTap = async (part, workspaceId, away, count) => {
          if (away) shell("input keyevent HOME");
          shell("logcat -c");
          await sleep(away || 500);
          const seen = ask("measure", { until: deck(workspaceId), count });
          seen.catch(() => {});
          await sleep(500);
          const { agentId } = byWorkspace.get(workspaceId);
          const body = JSON.stringify({ serverId, workspaceId, agentId, reason: "finished" });
          const traceEnd = isTraced ? traced() : null;
          if (traceEnd) await sleep(1500);
          const used = threads();
          shell(
            `am start -n ${APP}/.MainActivity --es google.message_id lab-${Date.now()} --es body '${body}'`,
          );
          const sample = await seen;
          const after = threads();
          const cpu = Object.fromEntries(
            Object.entries(after).map(([name, ms]) => [name, ms - (used[name] ?? 0)]).filter(([, ms]) => ms > 20),
          );
          const { zero, steps: android } = startSteps(`${APP}/.MainActivity`);
          const trace = traceEnd ? await traceEnd() : undefined;
          record(variant, part, { ...sample, tapAt: zero - sample.startedAt, android, cpu, trace });
        };
        const ways = {
          list: async (part, id, count) => {
            await drawer();
            await measured(variant, part, { ...opening(id), until: deck(id), count });
          },
          go: (part, id, count) =>
            measured(variant, part, { go: { serverId, workspaceId: id }, until: deck(id), count }),
          "tap-front": (part, id, count) => byTap(part, id, 0, count),
          "tap-3s": (part, id, count) => byTap(part, id, 3000, count),
          "tap-60s": (part, id, count) => byTap(part, id, 60_000, count),
        };
        for (const count of [false, true])
          for (const id of targets.slice(0, count ? 1 : 4))
            for (const [way, open] of Object.entries(ways)) {
              if (isTraced && (count || !["tap-front", "tap-3s"].includes(way))) continue;
              await ask("go", { serverId, workspaceId: home.workspaceId });
              await sleep(4000);
              const part = `way-${way}${count ? "-count" : ""}`;
              await attempt(variant, part, () => open(part, id, count));
              await sleep(3000);
            }
        await client.close();
        return;
      }
      // "tapsafter": only the tap in the list right after a message.
      const isOnly = process.env.LABEL.includes("tapsafter");
      await road("news-back-soon", 0, isOnly ? targets.slice(0, 4).concat(targets.slice(0, 4)) : targets.slice(0, 4));
      if (isOnly) {
        await client.close();
        return;
      }
      await launch();
      await sleep(8000);
      const tapped = async (part, workspaceId) => {
        await ask("go", { serverId, workspaceId: home.workspaceId });
        await sleep(4000);
        shell("input keyevent HOME; logcat -c");
        await sleep(60_000);
        const news = `News${Date.now()}`;
        const { agentId } = byWorkspace.get(workspaceId);
        await client.sendAgentMessage(agentId, `${news}: emit 1 coalesced agent stream updates`);
        await client.waitForFinish(agentId, 60_000);
        await sleep(1500);
        // Its answer comes when the words are there; the app hears of it before the tap.
        const seen = ask("measure", { until: { ...deck(workspaceId), news } });
        seen.catch(() => {});
        await sleep(500);
        const body = JSON.stringify({ serverId, workspaceId, agentId, reason: "finished" });
        let sample;
        const tap = async () => {
          shell(
            `am start -n ${APP}/.MainActivity --es google.message_id lab-${Date.now()} --es body '${body}'`,
          );
          sample = await seen;
        };
        // "sampled": where the script's thread spends its time. Slower, so never for the times.
        if (process.env.LABEL.includes("sampled")) await sampled(variant, `${part}-${Date.now()}`, tap);
        else await tap();
        const { zero, steps: android } = startSteps(`${APP}/.MainActivity`);
        // Android's main thread, when something had to wait there: [when, how long].
        const waits = shell("logcat -d -s SPEEDUI:I")
          .split("\n")
          .map((line) => /SPEEDUI\s*: (\d+) (\d+)/.exec(line))
          .filter(Boolean)
          .map((found) => [Number(found[1]) - zero, Number(found[2])]);
        record(variant, part, { ...sample, tapAt: zero - sample.startedAt, android, waits });
        await sleep(3000);
      };
      // Saved on the phone and not opened since the app started, then opened a moment ago.
      for (const id of targets.slice(0, 3))
        await attempt(variant, "news-tap-saved", () => tapped("news-tap-saved", id));
      for (const id of targets.slice(0, 3))
        await attempt(variant, "news-tap-open", () => tapped("news-tap-open", id));
      await client.close();
      return;
    }
    await road("news-new", 4000, targets);
    await road("news-back", 4000, targets.slice(0, 4));
    await road("news-back-soon", 0, targets.slice(0, 4));
    await launch();
    await sleep(8000);
    await road("news-saved", 4000, targets);
    record(variant, "carried", { ...carried });
    await client.close();
    return;
  }
  await attempt(variant, "open-short", async () => {
    // "far": the app has been open for a minute, as when he reads one chat before he taps the next.
    if (isFar) {
      await sleep(60_000);
      record(variant, "pages", { at: pages.filter((at) => at > pairedAt).map((at) => Math.round(at - pairedAt)) });
    }
    await drawer();
    const rows = isTablet
      ? chats.map((chat) => chat.workspaceId)
      : (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
    console.log(variant, "rows built", rows.length);
    const known = new Set(chats.map((chat) => chat.workspaceId));
    // "far": the chats with the latest news first, which is what he taps and what the app reads ahead.
    const latest = () => chats.map((chat) => chat.workspaceId).reverse().filter((id) => rows.includes(id));
    const targets = (isFar ? latest() : rows).filter((id) => known.has(id) && id !== home.workspaceId).slice(0, isFar ? 8 : 4);
    if (targets.length < 3) throw new Error(`only ${targets.length} rows to open`);
    if (isFar) record(variant, "carried", { ...carried });
    for (const [index, workspaceId] of targets.entries()) {
      if (index > 0) await drawer();
      const open = () =>
        measure("open-short", { ...opening(workspaceId), until: deck(workspaceId) });
      // "opens": which code an opening spends its time in, one profile per opening.
      if (count && process.env.LABEL.includes("opens"))
        await sampled(variant, `open${index + 1}-${Date.now()}`, open);
      else await open();
      opened.push(workspaceId);
      record(variant, "memory", memoryParts());
    }
  });
  if (isFar) {
    // Once more, now that every one of them is saved on the phone.
    await launch();
    await sleep(8000);
    await attempt(variant, "saved", async () => {
      for (const workspaceId of opened) {
        await drawer();
        await measure("saved", { ...opening(workspaceId), until: deck(workspaceId) });
      }
    });
    // Nothing new, opened a moment ago in the same app.
    await attempt(variant, "back", async () => {
      for (const workspaceId of opened) {
        await drawer();
        await measure("back", { ...opening(workspaceId), until: deck(workspaceId) });
      }
    });
    return;
  }
  if (process.env.LABEL.includes("opens")) return;
  if (process.env.LABEL.includes("film")) {
    // What he sees while a chat opens: one film per chat, no timing.
    await attempt(variant, "film", async () => {
      await drawer();
      const known = new Set(chats.map((chat) => chat.workspaceId));
      const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
      const targets = rows
        .filter((id) => known.has(id) && !opened.includes(id) && id !== home.workspaceId)
        .slice(0, 3);
      for (const [index, workspaceId] of targets.entries()) {
        if (index > 0) await drawer();
        const film = spawn("adb", [
          "shell",
          "screenrecord",
          "--time-limit",
          "7",
          "/sdcard/film.mp4",
        ]);
        const ended = new Promise((resolve) => film.on("exit", resolve));
        await sleep(1500);
        await measured(variant, "filmed", {
          ...opening(workspaceId),
          until: deck(workspaceId),
          count,
        });
        await ended;
        adb("pull", "/sdcard/film.mp4", `${out}/${variant}-film-${index}-${Date.now()}.mp4`);
      }
    });
  }
  await attempt(variant, "switch-back", async () => {
    for (const workspaceId of [opened.at(-2), opened.at(-1), opened.at(-2)]) {
      await drawer();
      await measure("switch-back", {
        ...opening(workspaceId),
        until: deck(workspaceId),
      });
    }
  });
  // "copyfirst": the screen as it last was drawn first from its own views, the real one after it; against as it is.
  // "under": back to a chat as he left it, drawn under the sidebar while that slides away; against as it is.
  if (process.env.LABEL.includes("under")) {
    await attempt(variant, "under", async () => {
      const [other, chat] = [opened.at(-2), opened.at(-1)];
      const key = `${serverId}:${chat}`;
      const leave = async (look, scroll) => {
        await ask("go", { serverId, workspaceId: chat });
        await sleep(3000);
        if (scroll) {
          for (let swipe = 0; swipe < scroll; swipe += 1) shell("input swipe 270 400 270 800 200");
          await sleep(1500);
        }
        if (look) await ask("keepLook", { testID: deck(chat).chat, key });
        else await ask("dropLook", { key });
        await ask("go", { serverId, workspaceId: other });
        await sleep(3000);
        await drawer();
      };
      const back = (part, look) =>
        measure(part, { ...opening(chat), until: { ...deck(chat), look } });
      for (let time = 0; time < 16; time += 1) {
        const look = time % 2 === 1;
        await leave(look);
        try {
          await back(look ? "back-look" : "back-plain", look);
        } catch (error) {
          console.log(variant, "look failed", String(error).slice(0, 200));
          writeFileSync(`${out}/${variant}-failed-${time}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
        }
        console.log(variant, "look log", time, JSON.stringify(await ask("lookLog", {})).slice(0, 1500));
        await sleep(1500);
      }
      for (let time = 0; time < 10; time += 1) {
        const look = time % 2 === 1;
        const scroll = time > 7 ? 2 : 0;
        await leave(look, scroll);
        const film = spawn("adb", ["shell", "screenrecord --time-limit 5 /sdcard/film.mp4"]);
        const ended = new Promise((resolve) => film.on("exit", resolve));
        await sleep(1500);
        await back("filmed", look);
        await ended;
        const name = `${look ? "look" : "plain"}${scroll ? "scrolled" : ""}`;
        adb("pull", "/sdcard/film.mp4", `${out}/${name}-film-${time}-${Date.now()}.mp4`);
      }
    });
    return;
  }
  // "picdark": pictures of Changes, light and dark, at rest and moved sideways.
  if (process.env.LABEL.includes("picdark")) {
    const shot = (name) =>
      writeFileSync(`${out}/${variant}-${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
    shell("settings put global sysui_demo_allowed 1");
    for (const night of ["no", "yes"])
      await attempt(variant, `changes-${night}`, async () => {
        shell(`cmd uimode night ${night}`);
        await launch();
        await sleep(6000);
        await ask("go", { serverId, workspaceId: opened.at(-1) });
        await sleep(4000);
        await ask("go", { serverId, workspaceId: big.workspaceId });
        await sleep(4000);
        await ask("press", { testID: "workspace-explorer-toggle" });
        await sleep(5000);
        shot(`changes-night-${night}`);
        shell("input swipe 400 700 150 700 400");
        await sleep(1500);
        shot(`changes-night-${night}-sideways`);
      });
    shell("cmd uimode night no");
    return;
  }
  // "stillmem": what a still of the last screen costs in memory: kept away, and on the screen over the real chat.
  if (process.env.LABEL.includes("stillmem")) {
    const look = async (what, part, time) => {
      await sleep(2500);
      const heap = await ask("heap");
      const looks = [];
      for (let again = 0; again < 3; again += 1) looks.push(memoryParts());
      const middle = (key) => looks.map((one) => one[key]).sort((a, b) => a - b)[1];
      record(variant, part, {
        what,
        time,
        heap,
        ...Object.fromEntries(Object.keys(looks[0]).map((key) => [key, middle(key)])),
      });
    };
    const ids = chats.slice(4, 14).map((chat) => chat.workspaceId);
    // Every chat once, so that the first opening's own memory is in both sides.
    for (const workspaceId of [...ids, big.workspaceId]) {
      await ask("go", { serverId, workspaceId });
      await sleep(2500);
    }
    for (const [name, workspaceId] of [
      ["short", ids[0]],
      ["long", big.workspaceId],
    ])
      await attempt(variant, `still-${name}`, async () => {
        await ask("go", { serverId, workspaceId });
        await sleep(4000);
        for (let time = 0; time < 5; time += 1) {
          await look("nothing", `still-${name}`, time);
          const views = await ask("copy", { testID: deck(workspaceId).chat });
          await look("kept", `still-${name}`, time);
          await ask("floor", { kind: "copy" });
          await look("on screen", `still-${name}`, time);
          await ask("clearFloor");
          await ask("dropCopies");
          if (time === 0) console.log(variant, name, "views copied", views);
        }
        await look("nothing", `still-${name}`, 5);
      });
    // Ten chats' stills kept at once, all chats left again.
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, "still-ten", async () => {
        for (const keep of [false, true]) {
          for (const workspaceId of ids) {
            await ask("go", { serverId, workspaceId });
            await sleep(2500);
            if (!keep) continue;
            await ask("copy", { testID: deck(workspaceId).chat });
            await ask("keepCopy");
          }
          await ask("go", { serverId, workspaceId: home.workspaceId });
          await look(keep ? "ten kept" : "none kept", "still-ten", time);
        }
        await ask("dropCopies");
        await look("dropped", "still-ten", time);
      });
    return;
  }
  if (process.env.LABEL.includes("copyfirst")) {
    await attempt(variant, "copyfirst-chat", async () => {
      const [other, chat] = [opened.at(-2), opened.at(-1)];
      for (let time = 0; time < 12; time += 1) {
        const copy = time % 2 === 1;
        await ask("go", { serverId, workspaceId: chat });
        await sleep(3000);
        const views = await ask("copy", { testID: deck(chat).chat });
        if (time === 0) console.log(variant, "views copied", views);
        await ask("go", { serverId, workspaceId: other });
        await sleep(3000);
        await drawer();
        await measure(copy ? "back-copy" : "back-plain", {
          ...opening(chat),
          until: deck(chat),
          copy,
        });
        await sleep(1500);
      }
      writeFileSync(
        `${out}/${variant}-copyfirst-end.png`,
        execFileSync("adb", ["exec-out", "screencap", "-p"]),
      );
    });
    for (const [part, testID, until] of [
      ["board", "sidebar-board", "board-screen"],
      ["needs-you", "sidebar-project-chip-needs-you", "needs-you-chat-"],
    ])
      await attempt(variant, `copyfirst-${part}`, async () => {
        for (let time = 0; time < 11; time += 1) {
          const copy = time > 0 && time % 2 === 0;
          await drawer();
          const how = copy ? "copy" : "plain";
          await measure(time === 0 ? `${part}-first` : `${part}-${how}`, {
            testID,
            until: { testID: until },
            copy,
          });
          await sleep(2000);
          await ask("copy", { testID: until, screen: true });
          shell("input keyevent BACK");
          await sleep(2500);
        }
      });
    return;
  }
  // "floor": beside the real screens, the same views with none of our code, one picture, and one line of text.
  if (process.env.LABEL.includes("floor")) {
    const shots = { n: 0 };
    const floors = async (part, target) => {
      const views = await ask("copy", target);
      const shot = `${FILES}/shot-${part}-${(shots.n += 1)}.png`;
      shell(`screencap -p ${shot}; chmod 644 ${shot}`);
      const seen = (kind) =>
        writeFileSync(
          `${out}/${variant}-${part}-${kind}-${shots.n}.png`,
          execFileSync("adb", ["exec-out", "screencap", "-p"]),
        );
      seen("real");
      for (const kind of ["copy", "text", "picture"])
        for (let time = 0; time < 5; time += 1) {
          await sleep(400);
          const before = threads();
          const sample = await ask("floor", { kind, uri: `file://${shot}` });
          record(variant, `floor-${part}-${kind}`, { ...sample, views, time, cpu: usedSince(before, threads()) });
          if (time === 0) seen(kind);
          await ask("clearFloor");
        }
    };
    await attempt(variant, "floor-chat", async () => {
      await sleep(3000);
      await floors("chat", { testID: deck(opened.at(-2)).chat });
      await ask("go", { serverId, workspaceId: big.workspaceId });
      await sleep(5000);
      await floors("long", { testID: deck(big.workspaceId).chat });
    });
    for (const [part, testID, until] of [
      ["board", "sidebar-board", "board-screen"],
      ["needs-you", "sidebar-project-chip-needs-you", "needs-you-chat-"],
    ])
      await attempt(variant, `floor-${part}`, async () => {
        for (let time = 1; time < 4; time += 1) {
          await drawer();
          await measure(`${part}-${time}`, { testID, until: { testID: until } });
          await sleep(2000);
          if (time === 3) await floors(part, { testID: until, screen: true });
          shell("input keyevent BACK");
          await sleep(2500);
        }
      });
    return;
  }
  // "every": each kind of opening a chat, many times: the long chat, back from it, and the long chat again.
  if (process.env.LABEL.includes("every")) {
    await attempt(variant, "open-long", async () => {
      for (let time = 0; time < 5; time += 1) {
        await sleep(4000);
        await measure(time === 0 ? "open-long" : "long-again", {
          go: { serverId, workspaceId: big.workspaceId },
          until: deck(big.workspaceId),
        });
        record(variant, "memory", memoryParts());
        if (time === 4) return;
        await sleep(4000);
        await drawer();
        await measure("back-from-long", {
          ...opening(opened.at(-1)),
          until: deck(opened.at(-1)),
        });
      }
    });
    return;
  }
  if (process.env.LABEL.includes("keep"))
    await attempt(variant, "idle", async () => {
      await sleep(5000);
      shell(`dumpsys gfxinfo ${APP} reset`);
      const before = threads();
      const idle = await ask("idle", { ms: 20_000 });
      const cpu = Object.fromEntries(
        Object.entries(threads())
          .map(([name, ms]) => [name, ms - (before[name] ?? 0)])
          .filter(([, ms]) => ms >= 30),
      );
      const frames = Number(
        /Total frames rendered: (\d+)/.exec(shell(`dumpsys gfxinfo ${APP}`))?.[1],
      );
      record(variant, "idle", { ...idle, frames, cpu });
      console.log(variant, "idle", JSON.stringify({ ...idle, frames, cpu }));
    });
  if (count)
    await attempt(variant, "switch-profile", async () => {
      await drawer();
      await sampled(variant, "switch-back", () =>
        ask("measure", {
          testID: `sidebar-workspace-row-${serverId}:${opened.at(-1)}`,
          until: deck(opened.at(-1)),
          count: false,
        }),
      );
    });
  if (count)
    await attempt(variant, "open-profile", async () => {
      await drawer();
      const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
      const fresh = rows.filter((id) => !opened.includes(id) && id !== home.workspaceId).at(5);
      await sampled(variant, "open-short", () =>
        ask("measure", {
          testID: `sidebar-workspace-row-${serverId}:${fresh}`,
          until: deck(fresh),
          count: false,
        }),
      );
    });
  if (count)
    await attempt(variant, "open-native", async () => {
      const views = await ask("animatedViews");
      writeFileSync(`${out}/${variant}-animated-views.json`, JSON.stringify(views, null, 1));
      console.log(variant, "views Reanimated wrote to", views.length);
      await drawer();
      const rows = (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
      const fresh = rows.filter((id) => !opened.includes(id) && id !== home.workspaceId).at(7);
      await sampledNative(variant, "open-native", () =>
        ask("measure", {
          testID: `sidebar-workspace-row-${serverId}:${fresh}`,
          until: deck(fresh),
          count: false,
        }),
      );
    });
  // The drawer has opened and closed several times by now: rows must still drag.
  if (!isTablet)
    await attempt(variant, "drag", async () => {
      await drawer();
      const order = async () =>
        (await ask("ids", { prefix: `sidebar-workspace-row-${serverId}:` })).map(rowOf);
      const before = await order();
      const [, from, , to] = before;
      const scale = 210 / 160;
      const point = async (id) => {
        const box = await ask("where", { testID: `sidebar-workspace-row-${serverId}:${id}` });
        return `${Math.round((box.x + box.width / 2) * scale)} ${Math.round((box.y + box.height / 2) * scale)}`;
      };
      shell(`input draganddrop ${await point(from)} ${await point(to)} 1500`);
      await sleep(1500);
      const after = await order();
      writeFileSync(
        `${out}/${variant}-drag.png`,
        execFileSync("adb", ["exec-out", "screencap", "-p"]),
      );
      record(variant, "drag", {
        built: before.length,
        from: before.indexOf(from),
        to: after.indexOf(from),
      });
      shell("input keyevent BACK");
      await sleep(1000);
    });
  await attempt(variant, "open-long", async () => {
    await measure("open-long", {
      go: { serverId, workspaceId: big.workspaceId },
      until: deck(big.workspaceId),
    });
    record(variant, "memory", memoryParts());
  });
  await attempt(variant, "scroll", async () => {
    await sleep(1000);
    shell(`dumpsys gfxinfo ${APP} reset`);
    const js = ask("frames", { ms: 5000 });
    for (let time = 0; time < 6; time += 1) shell("input swipe 250 350 250 950 220");
    const info = shell(`dumpsys gfxinfo ${APP}`);
    const read = (label) => Number(new RegExp(`${label}: (\\d+)`).exec(info)?.[1] ?? NaN);
    record(variant, "scroll", {
      js: await js,
      frames: read("Total frames rendered"),
      janky: read("Janky frames"),
      p90: read("90th percentile"),
      p99: read("99th percentile"),
    });
  });
  await attempt(variant, "changes", async () => {
    for (let time = 0; time < (count ? 1 : 3); time += 1) {
      if (time > 0) {
        await launch();
        await sleep(6000);
      }
      await measure("changes", { testID: "workspace-explorer-toggle", until: { diff: true } });
      if (time === 0 && !count)
        writeFileSync(
          `${out}/${variant}-changes.png`,
          execFileSync("adb", ["exec-out", "screencap", "-p"]),
        );
    }
  });
  await launch();
  await sleep(6000);
  await attempt(variant, "search", async () => {
    await drawer();
    await measure("search", {
      testID: "sidebar-search",
      until: { testID: "command-center-input" },
    });
  });
  await launch();
  await sleep(6000);
  await attempt(variant, "board", async () => {
    await drawer();
    await measure("board", { testID: "sidebar-board", until: { testID: "board-screen" } });
  });
  await launch();
  await sleep(6000);
  await attempt(variant, "needs-you", async () => {
    await drawer();
    await measure("needs-you", {
      testID: "sidebar-project-chip-needs-you",
      until: { testID: "needs-you-chat-" },
    });
  });
}

const blank = "lab.blank/.MainActivity";
/** Every step of a start on the phone's own clock, in ms after Android was asked for the app. */
function startSteps(component) {
  const steps = {};
  let zero = null;
  for (const line of shell(
    "logcat -d -v epoch -s ActivityTaskManager:I ActivityManager:I SPEEDMARK:I",
  ).split("\n")) {
    const at = Number(/^\s*(\d+\.\d+)/.exec(line)?.[1]) * 1000;
    if (line.includes("START u0") && line.includes(component)) zero = at;
    if (zero === null) continue;
    if (line.includes("Start proc") && line.includes(component.split("/")[0]))
      steps.process ??= at - zero;
    if (line.includes("Displayed") && line.includes(component)) steps.displayed ??= at - zero;
    const name = /SPEEDMARK\s*: (\S+)/.exec(line)?.[1];
    if (name) steps[name] ??= at - zero;
  }
  return { zero, steps };
}
async function bootOnce(film, onChat = () => {}) {
  shell("input keyevent HOME");
  await sleep(2500);
  shell("logcat -c");
  let ended = null;
  if (film) {
    const recording = spawn("adb", [
      "shell",
      "screenrecord",
      "--time-limit",
      "16",
      "/sdcard/boot.mp4",
    ]);
    ended = new Promise((resolve) => recording.on("exit", resolve));
    await sleep(1500);
  }
  const before = threadsOfSystem();
  const { cold } = await launch();
  const seen = await Promise.race([cold, sleep(60_000)]);
  if (!seen) throw new Error("no chat after a cold start");
  onChat();
  shell(`touch ${FILES}/picture-off; chmod 777 ${FILES}/picture-off`);
  await sleep(2500);
  const { zero, steps } = startSteps(`${APP}/.MainActivity`);
  const js = seen.loadedAtEpoch - zero;
  Object.assign(steps, {
    js,
    modules: js + seen.moduleDone,
    firstCommit: js + seen.firstCommit,
    message: js + seen.message,
    uncovered: js + seen.committed,
    drawn: js + seen.sinceLoad,
  });
  const fresh = await ask("fresh");
  if (fresh) steps.fresh = js + fresh;
  if (film) {
    await ended;
    adb("pull", "/sdcard/boot.mp4", film);
  }
  return {
    steps,
    modtimes: seen.modtimes,
    native: seen.native,
    cpu: Object.fromEntries(Object.entries(threads()).filter(([, ms]) => ms >= 30)),
    load: before,
  };
}
const threadsOfSystem = () => shell("cat /proc/loadavg").trim();
/** Per drawn picture since the last `logcat -c`: ms after `zero`, then what LabFrames.watch writes. */
const framesSince = (zero) =>
  [...shell("logcat -d -s SPEEDFRAME:I").matchAll(/SPEEDFRAME\s*: ([\d ]+)/g)].map((match) => {
    const [due, ...parts] = match[1].trim().split(" ").map(Number);
    return [Math.round(due - zero), ...parts];
  });
/** Starts of an app that has no lab driver in it: only Android's own marks. */
async function plainStarts(variant, app) {
  for (let time = 0; time < 5; time += 1)
    await attempt(variant, "boot", async () => {
      shell(`input keyevent HOME; am force-stop ${app}`);
      await sleep(2000);
      shell(`logcat -c; am start -n ${app}/.MainActivity`);
      await sleep(5000);
      const { zero, steps } = startSteps(`${app}/.MainActivity`);
      record(variant, "boot", { steps, uiFrames: framesSince(zero) });
      if (time === 0)
        writeFileSync(
          `${out}/${variant}-boot.png`,
          execFileSync("adb", ["exec-out", "screencap", "-p"]),
        );
    });
}
/** What a push could prepare: the process is made by a broadcast, the tap comes 14 s later. */
async function pushed(variant, mode, film) {
  shell(`input keyevent HOME; am force-stop ${APP}`);
  await sleep(2000);
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", hostPort);
  const cold = new Promise((resolve) => (onCold = (_, detail) => resolve(detail)));
  shell(`logcat -c; am broadcast -f 0x20 -n ${APP}/.LabWake --es mode ${mode}`);
  await sleep(14_000);
  const spent = threads();
  let ended = null;
  if (film) {
    const recording = spawn("adb", [
      "shell",
      "screenrecord",
      "--time-limit",
      "9",
      "/sdcard/push.mp4",
    ]);
    ended = new Promise((resolve) => recording.on("exit", resolve));
    await sleep(1500);
  }
  shell(`am start -n ${APP}/.MainActivity`);
  await sleep(9000);
  const seen = await Promise.race([cold, sleep(1000)]);
  const { zero, steps } = startSteps(`${APP}/.MainActivity`);
  // Our own marks, from the tap: below 0 it was done before there was a window.
  if (seen) {
    const js = seen.loadedAtEpoch - zero;
    Object.assign(steps, {
      js,
      firstCommit: js + seen.firstCommit,
      message: js + seen.message,
      uncovered: js + seen.committed,
      drawn: js + seen.sinceLoad,
    });
  }
  if (film) {
    await ended;
    adb("pull", "/sdcard/push.mp4", film);
  }
  writeFileSync(
    `${out}/${variant}-push-${mode}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"]),
  );
  record(variant, `push-${mode}${film ? "-film" : ""}`, {
    steps,
    uiFrames: framesSince(zero),
    spent: Object.values(spent).reduce((sum, ms) => sum + ms, 0),
    cpu: Object.fromEntries(Object.entries(spent).filter(([, ms]) => ms >= 30)),
  });
}
/** Where the time of a start goes in Android's own words: what every thread of the app is in, once a millisecond. */
async function methodTraces(variant, app) {
  shell(`cmd package compile -m verify -f ${app}`);
  for (let time = 0; time < 4; time += 1) {
    const file = `/data/local/tmp/${variant}-${time}.trace`;
    shell(`input keyevent HOME; am force-stop ${app}`);
    await sleep(2000);
    shell(`logcat -c; am start --start-profiler ${file} --sampling 1000 -n ${app}/.MainActivity`);
    await sleep(7000);
    shell(`am profile stop ${app}`);
    await sleep(3000);
    adb("pull", file, `${out}/${variant}-${time}.trace`);
    record(variant, "methods", { steps: startSteps(`${app}/.MainActivity`).steps });
  }
}
/** What Android compiled at the install, how long the install took and how big the result is. */
function compiledState(variant, app, ms) {
  const info = shell(`dumpsys package dexopt | grep -A 12 "\\[${app}\\]"`);
  const size = shell(`du -ak $(dirname $(pm path ${app} | head -1 | cut -d: -f2)) | tail -40`);
  console.log(variant, "installed in", Math.round(ms), info, size);
  writeFileSync(`${out}/${variant}-dexopt.txt`, `${Math.round(ms)} ms\n${info}\n${size}`);
}
/** One phase of starts after a fresh install, the same after Android's own work of one night. */
async function aheadSession(variant) {
  const starts = async (part) => {
    for (let time = 0; time < 5; time += 1)
      await attempt(variant, part, async () => record(variant, part, await bootOnce(null)));
  };
  await starts("boot");
  await attempt(variant, "night", async () => {
    console.log(shell("cmd package bg-dexopt-job 2>&1 || true").slice(-300));
    compiledState(`${variant}-night`, APP, 0);
  });
  await starts("boot-night");
}
/** The address Google gave the app, as the app told the host. */
const oldAddresses = new Set();
async function pushAddress() {
  for (let time = 0; time < 60; time += 1) {
    try {
      // Each build is a new app to Google. The one before it is gone, and so is its address.
      const all = readFileSync("/tmp/speed-home/push-tokens.json", "utf8").match(/ExponentPushToken\[[^\]"]+\]/g);
      const address = all?.find((one) => !oldAddresses.has(one));
      if (address) {
        for (const one of all) oldAddresses.add(one);
        return address;
      }
    } catch {
      // Not there yet.
    }
    await sleep(3000);
  }
  throw new Error("no push address");
}
/** What packages/server/src/server/push/push-service.ts sends, through Expo and Google. */
async function sendPush(address, workspace, reason, title = "Agent needs permission") {
  const post = (path, body) =>
    fetch(`https://exp.host/--/api/v2/push/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    }).then((answer) => answer.json());
  const at = Date.now();
  const sent = await post("send", [
    {
      to: address,
      title,
      body: "Lab",
      data: {
        serverId,
        workspaceId: workspace.workspaceId,
        agentId: workspace.agentId,
        ...(reason === "question" ? { reason: "finished", question: true } : { reason }),
      },
      sound: "default",
      priority: "high",
    },
  ]);
  return {
    at,
    took: Date.now() - at,
    receipt: async () =>
      JSON.stringify([sent.data, await post("getReceipts", { ids: sent.data.map(({ id }) => id).filter(Boolean) })])
        .replaceAll(address, "<address>"),
  };
}
const proofLog = (at) =>
  shell("logcat -d -v epoch -s PROOF:I ActivityManager:I SPEEDMARK:I FirebaseMessaging:V")
    .split("\n")
    .filter((line) => /PROOF|sh\.paseo\.debug|Firebase|SPEEDMARK/.test(line))
    .map((line) => {
      const time = Number(line.trim().split(/\s+/)[0]) * 1000;
      return `${Math.round(time - at)} ${line.trim().replace(/^\S+\s+/, "").slice(0, 600)}`;
    })
    .join("\n");
/**
 * The app is closed, a real push says that a chat needs him, and he taps it later or at once. "now" is
 * the app without the work at the push.
 */
async function readySession(variant) {
  if (isFar) roundTrip = 150;
  const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `ready-${Date.now()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  await client.connect();
  const address = await pushAddress();
  const isNew = variant !== "now";
  const home = chats[3];
  const saved = `/data/data/${APP}/shared_prefs/paseo-ready-at-push.xml`;
  const pid = () => shell(`pidof ${APP} || true`).trim();
  const jobs = () =>
    shell(`dumpsys jobscheduler | grep -E "JOB #.*(73421|73422)" || true`).trim().split("\n").slice(0, 4).join(" | ");
  const work = () => {
    const xml = shell(`cat ${saved} 2>/dev/null || true`);
    const list = /name="log">([^<]*)</.exec(xml)?.[1] ?? "[]";
    return JSON.parse(list.replaceAll("&quot;", '"'));
  };
  const picture = (name) =>
    writeFileSync(`${out}/${variant}-${name}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  shell("settings put global auto_time 0");
  /** Phone at home on the home chat, then ended as Android ends it when it needs the memory. */
  const close = async ({ keepLimit = false, settings } = {}) => {
    await launch();
    await sleep(6000);
    if (settings) {
      await ask("settings", settings);
      await sleep(1500);
    }
    await ask("go", { serverId, workspaceId: home.workspaceId });
    // The app tells the host about earlier work five seconds after it is there.
    await sleep(6000);
    shell("cmd notification cancel_all 2>/dev/null || true; input keyevent HOME");
    await sleep(3000);
    shell(`am kill ${APP}`);
    await sleep(1500);
    if (pid()) throw new Error("the app is still there");
    if (!keepLimit) shell(`rm -f ${saved}`);
  };
  const newMessage = async (chat) => {
    const words = `News${Date.now()}`;
    await client.sendAgentMessage(chat.agentId, `${words}: emit 1 coalesced agent stream updates`);
    await client.waitForFinish(chat.agentId, 60_000);
    return words;
  };
  /** The push, and how long until the app's process was there (null: it never was). */
  const push = async (chat, reason = "permission", ms = 25_000) => {
    shell("logcat -c");
    const before = pid();
    const sent = await sendPush(address, chat, reason);
    let process = null;
    while (process === null && Date.now() - sent.at < ms) {
      if (pid() && pid() !== before) process = Date.now() - sent.at;
      else await sleep(200);
    }
    return { sent, process };
  };
  const tap = (chat) => ({
    extras: `--es google.message_id lab-${Date.now()} --es body '${JSON.stringify({ serverId, workspaceId: chat.workspaceId, agentId: chat.agentId, reason: "permission" })}'`,
  });
  const icon = { extras: "-a android.intent.action.MAIN -c android.intent.category.LAUNCHER" };
  let isThere = Promise.resolve();
  let hasCode = false;
  const willBeThere = () => {
    hasCode = false;
    isThere = new Promise((resolve) => (onHello = resolve)).then(() => (hasCode = true));
  };
  const open = async (part, chat, words, { extras }, facts = {}, film = false) => {
    let ended = null;
    if (film) {
      const recording = spawn("adb", ["shell", "screenrecord", "--time-limit", "12", "/sdcard/ready.mp4"]);
      ended = new Promise((resolve) => recording.on("exit", resolve));
      await sleep(1500);
    }
    const expect = { ...deck(chat.workspaceId), agentId: chat.agentId, words, wanted: words ? ["shown", "words"] : ["shown"] };
    // Only an app whose code runs can listen before the tap.
    const early = hasCode && pid() ? ask("expect", expect).catch(() => null) : null;
    const memoryBefore = pid() ? memory() : 0;
    shell(`logcat -c; am start -n ${APP}/.MainActivity ${extras}`);
    if (!early) await Promise.race([isThere, sleep(40_000)]);
    const found = (await early) ?? (await ask("expect", expect));
    await sleep(2500);
    const { zero, steps } = startSteps(`${APP}/.MainActivity`);
    for (const [name, at] of Object.entries(found)) steps[name] = Math.round(at - zero);
    if (film) {
      await ended;
      adb("pull", "/sdcard/ready.mp4", `${out}/${variant}-${part}-${Date.now()}.mp4`);
    }
    picture(part);
    record(variant, part, { steps, memoryBefore, ...facts, work: work().at(-1) });
  };
  const later = async (part, chat, film) => {
    await close();
    const words = await newMessage(chat);
    willBeThere();
    const { process } = await push(chat, "question", isNew ? 25_000 : 4000);
    await sleep(isNew ? 22_000 : 6000);
    await open(part, chat, words, tap(chat), { process, jobs: jobs() }, film);
  };
  const forward = (minutes) => shell(`date @$(( $(date +%s) + ${minutes * 60} ))`);
  /** Real pushes, real taps on the notification, and the app from the list of apps. */
  const oldTaps = async ([a, b, c], isLong) => {
    const dump = () => shell("uiautomator dump /sdcard/u.xml > /dev/null 2>&1; cat /sdcard/u.xml");
    const tapNotification = async (title) => {
      shell("cmd statusbar expand-notifications");
      for (let time = 0; time < 8; time += 1) {
        await sleep(1500);
        const box = new RegExp(`text="${title}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(dump());
        if (!box) continue;
        const [x1, y1, x2, y2] = box.slice(1).map(Number);
        shell(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
        return;
      }
      picture(`no-${title}`);
      throw new Error(`no notification ${title}`);
    };
    /** Which of the chats is on the screen, once the app is there. */
    const which = async () => {
      await Promise.race([isThere, sleep(40_000)]);
      await sleep(12_000);
      const { front } = await ask("front", {});
      return Object.entries({ a, b, c, home }).find(([, chat]) => front.includes(chat.workspaceId))?.[0] ?? front;
    };
    const end = async () => {
      shell("input keyevent HOME");
      await sleep(3000);
      shell(`am kill ${APP}`);
      await sleep(1500);
      if (pid()) throw new Error("the app is still there");
    };
    const step = async (part, how) => {
      willBeThere();
      await how();
      const opened = await which();
      picture(part);
      record(variant, part, { opened, log: isNew ? work().at(-1)?.opened : undefined });
    };
    await close();
    const task = /Task\{\S+ #(\d+) type=standard A=\d+:sh\.paseo\.debug/.exec(shell("dumpsys activity activities"))?.[1];
    shell(`am stack remove ${task}; sleep 2; am kill ${APP}`);
    await sendPush(address, a, "finished", "Tap A");
    await step("old-tap-a", () => tapNotification("Tap A"));
    // More taps than the app remembers, all in the window that tap A made.
    for (let more = 0; isLong && more < 22; more += 1) {
      shell(`am start -n ${APP}/.MainActivity ${tap(more % 2 ? a : c).extras}`);
      await sleep(1200);
    }
    await end();
    await sendPush(address, b, "finished", "Tap B");
    await step("old-tap-b", () => tapNotification("Tap B"));
    await end();
    if (isNew) {
      forward(11);
      willBeThere();
      await sendPush(address, c, "question", "Tap C");
      await sleep(25_000);
    }
    const wasThere = isThere;
    await step("old-tap-recents", async () => {
      if (isNew) isThere = wasThere;
      shell("input keyevent APP_SWITCH; sleep 3");
      picture("recents");
      shell("input tap 270 520");
    });
  };
  if (process.env.LABEL.includes("oldtaps")) {
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, "old-taps", () => oldTaps(chats.slice(5 + 3 * time, 8 + 3 * time), time === 1));
    if (!process.env.LABEL.includes("racetaps")) return client.close();
  }
  const targets = chats.slice(5, 11);
  // Saved on the phone, as after a day of use.
  for (const chat of targets) {
    await ask("go", { serverId, workspaceId: chat.workspaceId });
    await sleep(3500);
  }
  const [first, second] = targets;
  const quietly = (name, run) => attempt(variant, name, run);
  /** The app is open in the background, a real push says that a chat needs him, and he taps it. "before" does no work. */
  const alive = async () => {
    const isWorking = variant.startsWith("after");
    shell(`pm grant ${APP} android.permission.RECORD_AUDIO || true`);
    const [a, b, c, d] = targets;
    const fresh = chats.slice(14, 26);
    let isAhead = false;
    const notes = () =>
      Number(shell(`dumpsys notification --noredact | grep -c "NotificationRecord.*pkg=${APP}" || true`));
    /** In front on a chat, then left with his links closed ten seconds later. */
    const leave = async (front = home, { away = 14_000, isClosed = true, isSamePause = false, before } = {}) => {
      if (!pid()) {
        await launch();
        await sleep(8000);
      }
      shell(`cmd statusbar collapse; am start -n ${APP}/.MainActivity ${icon.extras}`);
      await sleep(2500);
      // Ten minutes are over, or the last work is in the future, which counts the same.
      const since = Number(shell("date +%s")) * 1000 - (work().at(-1)?.at ?? 0);
      if (!isSamePause && since > -60_000 && since < 660_000) {
        forward(isAhead ? -11 : 11);
        isAhead = !isAhead;
      }
      await ask("go", { serverId, workspaceId: front.workspaceId });
      await sleep(4000);
      await before?.();
      shell("input keyevent HOME");
      await sleep(away);
      if (isClosed) await ask("closeLinks");
      await sleep(1000);
    };
    /** Sends the push and waits until the phone shows it and, where work is due, until that has begun. */
    const arrive = async (chat, reason = "question", isDue = isWorking) => {
      const before = { notes: notes(), id: work().at(-1)?.id };
      const start = performance.now();
      const sent = await sendPush(address, chat, reason);
      const facts = {};
      while (performance.now() - start < 30_000) {
        if (!facts.shownMs && notes() > before.notes) facts.shownMs = Math.round(performance.now() - start);
        const entry = work().at(-1);
        if (entry && entry.id !== before.id) facts.beganMs ??= Math.round(performance.now() - start);
        if (facts.shownMs && (facts.beganMs || !isDue)) break;
        await sleep(100);
      }
      facts.receipt = await sent.receipt().catch(() => null);
      return facts;
    };
    const ended = async () => {
      for (let time = 0; time < 100 && work().at(-1)?.outcome === "cut off"; time += 1) await sleep(250);
    };
    const listen = (chat, words) => {
      const seen = ask("measure", { until: { ...deck(chat.workspaceId), ...(words ? { news: words } : {}) } });
      seen.catch(() => {});
      return seen;
    };
    const press = async (part, seen, { extras }, facts, film) => {
      let over = null;
      if (film) {
        const filming = spawn("adb", ["shell", "screenrecord", "--time-limit", "8", "/sdcard/alive.mp4"]);
        over = new Promise((resolve) => filming.on("exit", resolve));
        await sleep(1200);
      }
      shell(`logcat -c; am start -n ${APP}/.MainActivity ${extras}`);
      const sample = await seen;
      const { zero, steps: android } = startSteps(`${APP}/.MainActivity`);
      picture(part);
      await sleep(3000);
      if (film) {
        await over;
        adb("pull", "/sdcard/alive.mp4", `${out}/${variant}-${part}-${Date.now()}.mp4`);
      }
      record(variant, part, { ...sample, tapAt: zero - sample.startedAt, android, ...facts, work: work().at(-1) });
    };
    const tapped = (part, chat, { front, film, ...left } = {}) =>
      quietly(part, async () => {
        await leave(front, left);
        const words = await newMessage(chat);
        await sleep(3000);
        const linkAtPush = await ask("link", { serverId });
        const facts = await arrive(chat);
        await ended();
        await sleep(12_000);
        const link = await ask("link", { serverId });
        const seen = listen(chat, words);
        await sleep(500);
        await press(part, seen, tap(chat), { ...facts, linkAtPush, link, memory: memory() }, film);
      });
    const isRest = /aliverest|alivephoto/.test(process.env.LABEL);
    if (!isRest) {
    // The twenty that count: a chat he had open before, his links closed as ten seconds after he left.
    for (let time = 0; time < 10; time += 1) await tapped("alive-tap", targets[time % targets.length]);
    await tapped("alive-film", a, { film: true });
    // As Android leaves it: the clock of the app stands still, so its links may never have been closed.
    for (const chat of [b, c, d]) await tapped("alive-still", chat, { away: 40_000, isClosed: false });
    // A chat this phone never opened.
    for (const chat of fresh.splice(0, 3)) await tapped("alive-new", chat);
    // The chat that was on the screen when he left.
    for (const chat of [a, b, c]) await tapped("alive-front", chat, { front: chat });
    // The tap comes while the work runs.
    for (const [index, wait] of [0, 150, 300, 500, 800, 1200].entries())
      await quietly("alive-during", async () => {
        const chat = targets[index];
        await leave();
        const words = await newMessage(chat);
        await sleep(3000);
        const seen = listen(chat, words);
        const facts = await arrive(chat);
        await sleep(isWorking ? wait : 500);
        await press("alive-during", seen, tap(chat), { ...facts, wait });
      });
    }
    // Photo on its way and a voice recording, also without the work: does it change what happens to them?
    /** A picture of noise, 4.5 MB that nothing makes smaller. */
    const noise = () => {
      const [width, height] = [1200, 1250];
      const rows = randomFillSync(Buffer.alloc(height * (1 + width * 3)));
      for (let y = 0; y < height; y += 1) rows[y * (1 + width * 3)] = 0;
      const part = (name, data) => {
        const body = Buffer.concat([Buffer.from(name), data]);
        const ends = Buffer.alloc(8);
        ends.writeUInt32BE(data.length, 0);
        ends.writeUInt32BE(crc32(body), 4);
        return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
      };
      const head = Buffer.alloc(13);
      head.writeUInt32BE(width, 0);
      head.writeUInt32BE(height, 4);
      head.set([8, 2, 0, 0, 0], 8);
      const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      writeFileSync("/tmp/photo.png", Buffer.concat([start, part("IHDR", head), part("IDAT", deflateSync(rows, { level: 0 })), part("IEND", Buffer.alloc(0))]));
      shell(`mkdir -p ${FILES}; chmod 777 ${FILES}`);
      adb("push", "/tmp/photo.png", `${FILES}/lab-photo.png`);
      shell(`chmod 666 ${FILES}/lab-photo.png`);
      return `file://${FILES}/lab-photo.png`;
    };
    for (let time = 0; time < 5; time += 1)
    await quietly("alive-photo", async () => {
      const before = () => {
        slowUp = 150_000;
        return ask("sendPhoto", { serverId, agentId: d.agentId, uri: noise() });
      };
      await leave(home, { away: 3000, isClosed: false, before });
      await sleep(9000);
      const linkBefore = await ask("link", { serverId });
      await newMessage(a);
      const facts = await arrive(a);
      await ended();
      const during = await ask("photo", {});
      const linkAfter = await ask("link", { serverId });
      let photo = during;
      for (let time = 0; time < 60 && !photo.arrivedMs; time += 1) {
        await sleep(3000);
        photo = await ask("photo", {});
      }
      await sleep(1000);
      const linkEnd = await ask("link", { serverId });
      record(variant, "alive-photo", { ...facts, linkBefore, during, linkAfter, photo, linkEnd, isThere: JSON.stringify(await client.fetchAgentTimeline(d.agentId, { direction: "tail", limit: 6 })).includes(photo.id), work: work().at(-1) });
    });
    slowUp = 0;
    if (process.env.LABEL.includes("alivephoto")) return;
    await quietly("alive-voice", async () => {
      let inFront = null;
      const before = async () => {
        await ask("record", {});
        await sleep(3000);
        inFront = await ask("recorded", {});
      };
      await leave(home, { before });
      const start = await ask("recorded", {});
      await newMessage(b);
      const facts = await arrive(b);
      await ended();
      const middle = await ask("recorded", {});
      await sleep(5000);
      const end = await ask("recorded", {});
      await ask("recordEnd", {});
      record(variant, "alive-voice", { ...facts, inFront, start, middle, end, work: work().at(-1) });
    });
    if (!isWorking) return;

    // He opens the app by its icon: his page, his draft and where his cursor stood stay.
    await quietly("alive-icon", async () => {
      const before = async () => {
        shell("input tap 200 1068; sleep 2; input text half%sa%sthought; input keyevent DPAD_LEFT; sleep 1");
        picture("alive-icon-before");
      };
      await leave(home, { before });
      const words = await newMessage(a);
      await sleep(3000);
      const facts = await arrive(a);
      await ended();
      const { agent } = await client.fetchAgent({ agentId: a.agentId });
      shell(`am start -n ${APP}/.MainActivity ${icon.extras}`);
      await sleep(4000);
      const { front } = await ask("front", {});
      picture("alive-icon-after");
      shell("input text X; sleep 1");
      picture("alive-icon-typed");
      record(variant, "alive-icon", {
        ...facts,
        words,
        requiresAttention: agent.requiresAttention,
        isHome: front.includes(home.workspaceId),
        work: work().at(-1),
      });
      shell("input keycombination 113 29; input keyevent DEL");
    });
    // He opens the app by its icon in the moment the push comes, before or while the work starts.
    for (const wait of [0, 0.1, 0.3])
      await quietly("alive-early", async () => {
        await leave();
        const idBefore = work().at(-1)?.id;
        const opened = adbAnyway(
          "shell",
          `old=$(grep lastAt ${saved}); while [ "$(grep lastAt ${saved})" = "$old" ]; do sleep 0.02; done; sleep ${wait}; am start -n ${APP}/.MainActivity ${icon.extras}`,
        );
        await sleep(300);
        await sendPush(address, a, "question");
        await opened;
        await sleep(3000);
        const jobsThen = jobs();
        const last = work().at(-1);
        shell("input keyevent HOME; sleep 2");
        shell(`am start -n ${APP}/.MainActivity ${icon.extras}; sleep 1`);
        const { front } = await ask("front", {});
        record(variant, "alive-early", {
          wait,
          jobsThen,
          didWork: last?.id !== idBefore,
          last,
          later: work().at(-1),
          isHome: front.includes(home.workspaceId),
        });
      });
    // The link is up for the first chat while a second one asks: the host must still choose a push.
    // This phone takes no push for a finished chat, so the choice is read in the host's log.
    const choices = () =>
      readFileSync(`${out}/daemon.log`, "utf8").split("\n").filter((line) => line.includes("Sending push notification")).length;
    for (let time = 0; time < 3; time += 1)
      await quietly("alive-two", async () => {
        const [one, two] = [targets[time], targets[time + 3]];
        await leave(home, { away: 20_000 });
        roundTrip = 1500;
        try {
          await newMessage(one);
          await sleep(4000);
          await arrive(one);
          for (let look = 0; look < 100 && (await ask("link", { serverId })) !== "connected"; look += 1) await sleep(50);
          const was = choices();
          await client.sendAgentMessage(two.agentId, "Second: emit 1 coalesced agent stream updates");
          await client.waitForFinish(two.agentId, 60_000);
          const outcome = work().at(-1)?.outcome;
          const link = await ask("link", { serverId });
          await sleep(500);
          const pushes = choices() - was;
          await ended();
          record(variant, "alive-two", { link, outcome, pushes, work: work().at(-1) });
        } finally {
          roundTrip = 150;
        }
      });
    // No tap: the link goes again, and the chat still asks.
    await quietly("alive-no-tap", async () => {
      await leave();
      await newMessage(c);
      await sleep(3000);
      const facts = await arrive(c);
      await ended();
      await sleep(3000);
      const link = await ask("link", { serverId });
      const { agent } = await client.fetchAgent({ agentId: c.agentId });
      record(variant, "alive-no-tap", {
        ...facts,
        link,
        requiresAttention: agent.requiresAttention,
        work: work().at(-1),
      });
    });
    const none = (name, prepare, reason, left) =>
      quietly(name, async () => {
        await leave(home, left);
        prepare?.();
        const lastBefore = work().at(-1)?.id;
        const facts = await arrive(d, reason, false);
        await sleep(6000);
        const last = work().at(-1);
        record(variant, name, { ...facts, didWork: last?.id !== lastBefore, last });
      });
    await none("alive-too-soon", null, "question", { isSamePause: true });
    await none("alive-finished", null, "finished");
    await none("alive-saver", () => shell("dumpsys battery unplug; cmd power set-mode 1"));
    shell("cmd power set-mode 0; dumpsys battery reset");
    const metered = (is) =>
      shell(`cmd netpolicy set metered-network AndroidWifi ${is}; cmd netpolicy set restrict-background ${is}; cmd netpolicy get restrict-background; cmd netpolicy list wifi-networks`);
    await none("alive-data-saver", () => console.log("data saver", metered(true)));
    console.log("data saver", metered(false));
    await none("alive-off", null, "question", { before: () => ask("settings", { readyAtPush: false }) });
    await ask("settings", { readyAtPush: true });
    await none("alive-in-front", () => shell(`am start -n ${APP}/.MainActivity ${icon.extras}; sleep 2`));
    // Deep sleep of the phone, and a host that is away.
    const asleep = () =>
      shell(
        "svc power stayon false; input keyevent SLEEP; dumpsys battery unplug; dumpsys deviceidle force-idle",
      );
    const awake = () =>
      shell(
        "dumpsys deviceidle unforce; dumpsys battery reset; svc power stayon true; input keyevent WAKEUP; wm dismiss-keyguard",
      );
    const hostGone = () => adbAnyway("reverse", "--remove", "tcp:6812");
    const hostBack = () => adb("reverse", "tcp:6812", hostPort);
    for (const [name, on, off] of [
      ["alive-doze", asleep, awake],
      ["alive-host-away", hostGone, hostBack],
    ])
      await quietly(name, async () => {
        await leave();
        await newMessage(a);
        await sleep(3000);
        await on();
        try {
          const facts = await arrive(a);
          await sleep(22_000);
          record(variant, name, { ...facts, jobs: jobs(), work: work().at(-1) });
        } finally {
          off();
        }
      });
    // The app after all that: a tap still works.
    if (isRest) return;
    await tapped("alive-last", b);
    // Closed at last, the push builds the screen as before.
    await quietly("alive-then-closed", async () => {
      await close();
      const words = await newMessage(c);
      willBeThere();
      const { process } = await push(c, "question");
      await sleep(22_000);
      await open("alive-then-closed", c, words, tap(c), { process }, false);
    });
    try {
      writeFileSync(`${out}/${variant}-log.jsonl`, readFileSync("/tmp/speed-home/ready-at-push.jsonl"));
    } catch (error) {
      console.log("no log on the host", error.message);
    }
  };
  if (process.env.LABEL.includes("pushalive")) {
    await alive();
    return client.close();
  }
  // The old screen is let go and a new one built, and he opens the app in that moment.
  const race = (wait) =>
    quietly("race", async () => {
      await close();
      willBeThere();
      await push(first);
      await sleep(22_000);
      forward(11);
      const words = await newMessage(second);
      willBeThere();
      shell("logcat -c");
      const opened = adbAnyway(
        "shell",
        // Firebase's first words when a push is there.
        `timeout 15 logcat -m 1 -e "analytics library is missing"; sleep ${wait}; am start -n ${APP}/.MainActivity ${tap(second).extras}`,
      );
      await sleep(500);
      await push(second, "permission", 100);
      await opened;
      await Promise.race([isThere, sleep(8000)]);
      const expect = { ...deck(second.workspaceId), agentId: second.agentId, words, wanted: ["shown", "words"] };
      const found = await Promise.race([ask("expect", expect), sleep(25_000)]);
      const { zero, steps } = startSteps(`${APP}/.MainActivity`);
      for (const [name, at] of Object.entries(found ?? {})) steps[name] = Math.round(at - zero);
      picture(`race-${wait}-${Date.now()}`);
      // The picture when the words are in the tree is too early for a slow machine.
      await sleep(6000);
      const { front } = await Promise.race([ask("front", {}), sleep(5000).then(() => ({ front: "no answer" }))]);
      const page = Object.entries({ first, second, home }).find(([, chat]) => front.includes(chat.workspaceId))?.[0] ?? front;
      picture(`race-${wait}-${Date.now()}`);
      record(variant, "race", { steps, wait, page, isThere: Boolean(found), work: work().at(-1) });
    });
  if (process.env.LABEL.includes("racetaps")) {
    for (const wait of [0, 0, 0, 0.05, 0.05, 0.1, 0.1, 0.15, 0.2, 0.3]) await race(wait);
    return client.close();
  }
  for (const chat of targets)
    await attempt(variant, "later", () => later("later", chat, true));
  for (const [index, chat] of targets.entries())
    await attempt(variant, "during", async () => {
      await close();
      const words = await newMessage(chat);
      willBeThere();
      const { process } = await push(chat, "permission", isNew ? 25_000 : 4000);
      await sleep(isNew ? 700 + index * 500 : 2000);
      await open("during", chat, words, tap(chat), { process, wait: 700 + index * 500 }, true);
    });
  if (!isNew) return client.close();

  const letGoNow = () =>
    shell(`svc power stayon false; input keyevent SLEEP; sleep 2; cmd jobscheduler run -f ${APP} 73422 2>&1 || true; svc power stayon true`);
  await quietly("icon", async () => {
    await close();
    const words = await newMessage(first);
    willBeThere();
    const { process } = await push(first);
    await sleep(22_000);
    await open("icon", home, null, icon, { process, words }, true);
  });
  await quietly("other", async () => {
    await close();
    const words = await newMessage(second);
    willBeThere();
    const { process } = await push(first);
    await sleep(22_000);
    await open("other", second, words, tap(second), { process }, true);
  });
  await quietly("let-go", async () => {
    await close();
    const words = await newMessage(first);
    willBeThere();
    const { process } = await push(first);
    await sleep(22_000);
    const built = memory();
    // With the screen on it waits, with the screen off the screen goes.
    console.log("let go, screen on:", jobs(), shell(`cmd jobscheduler run -f ${APP} 73422 2>&1 || true`));
    await sleep(3000);
    const kept = memory();
    console.log("kept", kept, "let go, screen off:", jobs(), letGoNow());
    await sleep(5000);
    const rest = memory();
    shell("input keyevent WAKEUP; wm dismiss-keyguard");
    await sleep(1500);
    willBeThere();
    await open("let-go", first, words, tap(first), { process, built, rest }, true);
  });
  await quietly("let-go-again", async () => {
    await close();
    willBeThere();
    await push(first);
    await sleep(22_000);
    letGoNow();
    await sleep(4000);
    shell("input keyevent WAKEUP; wm dismiss-keyguard");
    forward(11);
    const words = await newMessage(second);
    willBeThere();
    await push(second, "permission", 6000);
    await sleep(22_000);
    await open("let-go-again", second, words, tap(second), { works: work().length }, true);
  });
  await quietly("again", async () => {
    await close();
    willBeThere();
    await push(first);
    await sleep(22_000);
    forward(11);
    const words = await newMessage(second);
    willBeThere();
    await push(second, "error", 6000);
    await sleep(22_000);
    await open("again", second, words, tap(second), { works: work().length }, true);
  });
  // Not in the list of apps any more: the tap is the first intent. Then the same again by the icon.
  await quietly("swiped", async () => {
    await close();
    const task = /Task\{\S+ #(\d+) type=standard A=\d+:sh\.paseo\.debug/.exec(shell("dumpsys activity activities"))?.[1];
    shell(`am stack remove ${task}; sleep 2; am kill ${APP}`);
    const words = await newMessage(first);
    willBeThere();
    const { process } = await push(first, "question");
    await sleep(22_000);
    await open("swiped", first, words, tap(first), { process, task }, true);
  });
  await quietly("icon-again", async () => {
    shell("input keyevent HOME; sleep 3");
    shell(`am kill ${APP}; sleep 2; rm -f ${saved}.bak`);
    forward(11);
    await newMessage(second);
    willBeThere();
    const { process } = await push(second, "question");
    await sleep(22_000);
    await open("icon-again", first, null, icon, { process }, true);
  });
  for (const wait of [0, 0, 0.05, 0.1, 0.15, 0.2, 0.3, 0.45]) await race(wait);
  // The switch as he sees it.
  await quietly("switch", async () => {
    await launch();
    await sleep(4000);
    await ask("path", "/settings/notifications");
    await sleep(3000);
    picture("switch");
  });
  // None of these may do any work.
  const none = async (name, how, run) =>
    quietly(name, async () => {
      await close(how);
      const worksBefore = work().length;
      const { sent, process } = await run();
      await sleep(8000);
      const shown = shell(`dumpsys notification --noredact | grep -c "pkg=${APP}" || true`).trim();
      record(variant, name, { process, worksBefore, works: work().length, shown, receipt: await sent.receipt() });
    });
  await none("too-soon", { keepLimit: true }, () => push(first, "permission", 8000));
  await none("finished", {}, () => push(first, "finished", 8000));
  // The switch is kept beside the limit, so that stays and the clock goes on.
  await none("switch-off", { keepLimit: true, settings: { readyAtPush: false } }, () => {
    forward(11);
    return push(first, "permission", 8000);
  });
  await close({ settings: { readyAtPush: true } });
  await none("battery-saver", {}, () => {
    shell("dumpsys battery unplug; cmd power set-mode 1");
    return push(first, "permission", 8000);
  });
  shell("cmd power set-mode 0; dumpsys battery reset");
  // How surely the notification comes, and how fast, with the host unreachable from the phone.
  await quietly("host-away", async () => {
    await close();
    await adbAnyway("reverse", "--remove", "tcp:6812");
    willBeThere();
    const { process } = await push(first);
    await sleep(28_000);
    await open("host-away", first, null, tap(first), { process }, false);
    adb("reverse", "tcp:6812", hostPort);
  });
  await launch();
  await sleep(9000);
  try {
    writeFileSync(`${out}/${variant}-log.jsonl`, readFileSync("/tmp/speed-home/ready-at-push.jsonl"));
  } catch (error) {
    console.log("no log on the host", error.message);
  }
  await client.close();
}
/** Can a push from Google start work in an app that is closed? */
async function proofSession(variant) {
  const address = await pushAddress();
  console.log("the host has an address for this phone");
  const cases = {
    killed: () => shell(`input keyevent HOME; sleep 3; am kill ${APP}`),
    swiped: () => {
      const task = /Task\{\S+ #(\d+) type=standard A=\d+:sh\.paseo\.debug/.exec(shell("dumpsys activity activities"))?.[1];
      shell(`input keyevent HOME; sleep 2; am stack remove ${task}; sleep 2; am kill ${APP}`);
      return task;
    },
    dozing: () =>
      shell(`input keyevent HOME; sleep 3; am kill ${APP}; svc power stayon false; input keyevent POWER; dumpsys battery unplug; dumpsys deviceidle force-idle`),
    stopped: () => shell(`input keyevent HOME; am force-stop ${APP}`),
  };
  for (const [name, close] of Object.entries(cases)) {
    await launch();
    await sleep(10_000);
    shell("cmd notification cancel_all 2>/dev/null || true");
    console.log(name, "closed:", close());
    await sleep(4000);
    console.log(name, "process before:", await adbAnyway("shell", `pidof ${APP}`));
    shell("logcat -c");
    const push = await sendPush(address, chats[5], "permission");
    await sleep(75_000);
    console.log(`== ${name}: sent in ${push.took} ms, ${await push.receipt()}\n${proofLog(push.at)}`);
    console.log(name, "process after:", await adbAnyway("shell", `pidof ${APP}`));
    if (name === "dozing")
      shell("dumpsys deviceidle unforce; dumpsys battery reset; svc power stayon true; input keyevent WAKEUP; wm dismiss-keyguard");
  }
}
async function warmSession(variant) {
  if (process.env.LABEL.includes("push")) {
    for (let time = 0; time < 4; time += 1)
      await attempt(variant, "boot", async () => record(variant, "boot", await bootOnce(null)));
    for (const mode of ["load", "build"]) {
      for (let time = 0; time < 4; time += 1)
        await attempt(variant, `push-${mode}`, () => pushed(variant, mode, null));
      for (let time = 0; time < 2; time += 1)
        await attempt(variant, `push-${mode}`, () =>
          pushed(variant, mode, `${out}/${variant}-push-${mode}-${Date.now()}.mp4`),
        );
    }
    return;
  }
  const starts = async (part, count) => {
    for (let time = 0; time < count; time += 1)
      await attempt(variant, part, async () => {
        const sample = await bootOnce(null);
        const { zero } = startSteps(`${APP}/.MainActivity`);
        record(variant, part, { ...sample, memory: memory(), uiFrames: framesSince(zero) });
      });
  };
  const films = (part) =>
    attempt(variant, part, async () =>
      record(variant, part, await bootOnce(`${out}/${variant}-${part}-${Date.now()}.mp4`)),
    );
  await starts("boot-first", 1);
  await starts("boot", 5);
  await films("boot-film");
  await films("boot-film");
  if (variant !== "now") return;
  shell(`touch ${FILES}/oldgen; chmod 777 ${FILES}/oldgen`);
  await starts("boot-oldgen", 5);
  shell(`rm -f ${FILES}/oldgen`);
  for (const mode of ["none", "load", "build"]) {
    for (let time = 0; time < 4; time += 1)
      await attempt(variant, `push-${mode}`, () => pushed(variant, mode, null));
    await attempt(variant, `push-${mode}`, () =>
      pushed(variant, mode, `${out}/${variant}-push-${mode}-${Date.now()}.mp4`),
    );
  }
  shell("pm uninstall lab.expo || true");
  adb("install", "/tmp/apk/expo.apk");
  await plainStarts("expo", "lab.expo");
  shell("pm uninstall lab.expo || true");
}
function adbAnyway(...args) {
  return new Promise((resolve) => spawn("adb", args).on("exit", resolve));
}
/** One start that ends on something else than the saved chat; every time in ms after Android was asked for the app. */
async function startCase(variant, part, { film, expect, ...how }) {
  shell("input keyevent HOME");
  await sleep(2500);
  shell("logcat -c");
  let ended = null;
  if (film) {
    const recording = spawn("adb", [
      "shell",
      "screenrecord",
      "--time-limit",
      "14",
      "/sdcard/case.mp4",
    ]);
    ended = new Promise((resolve) => recording.on("exit", resolve));
    await sleep(1500);
  }
  await launch(how);
  const found = await ask("expect", expect);
  await sleep(2500);
  const { zero, steps } = startSteps(`${APP}/.MainActivity`);
  for (const [name, at] of Object.entries(found)) steps[name] = at - zero;
  const stamps = (await ask("stamps")).map(([name, at]) => [name, Math.round(at - zero)]);
  if (film) {
    await ended;
    adb("pull", "/sdcard/case.mp4", `${out}/${variant}-${part}-${Date.now()}.mp4`);
  }
  record(variant, part, { steps, stamps });
  writeFileSync(
    `${out}/${variant}-${part}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"]),
  );
}
async function caseSession(variant) {
  const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `cases-${Date.now()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  await client.connect();
  const home = chats[3];
  const goTo = async ({ workspaceId }) => {
    await ask("go", { serverId, workspaceId });
    await sleep(5000);
  };
  const shows = ({ workspaceId, agentId }) => ({ ...deck(workspaceId), agentId });
  const tapOn = ({ workspaceId, agentId }) => ({
    extras: `--es google.message_id lab-${Date.now()} --es body '${JSON.stringify({ serverId, workspaceId, agentId, reason: "finished" })}'`,
  });
  // Many of the two starts whose spread is too wide for a few: no films, they slow the emulator.
  const isUncertain = process.env.LABEL.includes("uncertain");
  const times = async (part, count, run) => {
    if (process.env.LABEL.includes("archivedonly") && part !== "archived") return;
    if (process.env.LABEL.includes("awayonly") && part !== "host-away") return;
    if (isUncertain && part !== "archived" && part !== "host-away") return;
    for (let time = 0; time < count; time += 1) await attempt(variant, part, () => run(time));
  };
  await times("plain", 6, (time) =>
    startCase(variant, "plain", {
      film: time > 2,
      expect: { ...shows(home), wanted: ["shown", "news"] },
    }),
  );
  await times("nothing-saved", 4, async (time) => {
    await goTo(home);
    shell(`am force-stop ${APP}`);
    shell(`find ${FILES} -name 'paseo*.db*' -delete`);
    await startCase(variant, "nothing-saved", {
      film: time === 3,
      expect: { ...shows(home), wanted: ["shown", "news"] },
    });
  });
  await times("tap-not-saved", 4, async (time) => {
    await goTo(home);
    // Every one a chat this app has never opened.
    const chat = chats[60 + time];
    await startCase(variant, "tap-not-saved", {
      ...tapOn(chat),
      film: time === 3,
      expect: { ...shows(chat), wanted: ["shown", "news"] },
    });
  });
  await times("tap-saved", 4, async (time) => {
    const chat = chats[10];
    await goTo(chat);
    await goTo(home);
    shell(`am force-stop ${APP}`);
    await client.sendAgentMessage(chat.agentId, "And now?");
    await client.waitForFinish(chat.agentId, 60_000);
    await startCase(variant, "tap-saved", {
      ...tapOn(chat),
      film: time === 3,
      expect: { ...shows(chat), wanted: ["shown", "news"] },
    });
  });
  await times("archived", isUncertain ? 8 : 3, async (time) => {
    // Another chat in every session: the host keeps it archived.
    const chat = archivable.pop();
    await goTo(chat);
    shell(`am force-stop ${APP}`);
    const { error } = await client.archiveWorkspace(chat.workspaceId, undefined, { force: true });
    if (error) throw new Error(String(error));
    const start = () =>
      startCase(variant, "archived", {
        film: time === 2 && !isUncertain,
        expect: {
          ...shows(chat),
          ids: ["workspace-archived-name"],
          wanted: ["workspace-archived-name"],
        },
      });
    await (variant.startsWith("prof") ? sampled(variant, `archived-${time}`, start) : start());
  });
  await goTo(home);
  const aways = process.env.LABEL.includes("awayonly") ? 16 : 8;
  await times("host-away", isUncertain ? aways : 3, () =>
    startCase(variant, "host-away", {
      isHostAway: true,
      expect: { ...shows(home), wanted: ["shown"] },
    }),
  );
  await launch();
  await sleep(6000);
  await ask("settings", { startInBoard: true });
  await sleep(1000);
  await times("on-board", 4, () =>
    startCase(variant, "on-board", {
      expect: { ids: ["board-screen", "board-chat-"], wanted: ["board-screen", "board-chat-"] },
    }),
  );
  await client.close();
}
async function bootSession(variant) {
  if (process.env.LABEL.includes("cases")) return caseSession(variant);
  const run = async (part, count) => {
    for (let time = 0; time < count; time += 1)
      await attempt(variant, part, async () => record(variant, part, await bootOnce(null)));
  };
  // The first one after an install is slower for reasons he meets once per update.
  await attempt(variant, "boot-first", async () =>
    record(variant, "boot-first", await bootOnce(null)),
  );
  await run("boot", 5);
  // The app is still in memory: with its window (hot), and after Android threw the window away (warm).
  const back = async (part) => {
    for (let time = 0; time < 5; time += 1)
      await attempt(variant, part, async () => {
        shell("input keyevent HOME");
        await sleep(3000);
        shell("logcat -c");
        const said = shell(`am start -W -n ${APP}/.MainActivity`);
        await sleep(3000);
        const { steps } = startSteps(`${APP}/.MainActivity`);
        steps.displayed ??= Number(/TotalTime: (\d+)/.exec(said)?.[1]);
        record(variant, part, { steps, kind: /LaunchState: (\w+)/.exec(said)?.[1] });
      });
  };
  await back("hot");
  shell("settings put global always_finish_activities 1");
  await back("warm");
  shell("settings put global always_finish_activities 0");
  for (let time = 0; time < (process.env.LABEL.includes("final") ? 3 : 1); time += 1)
    await attempt(variant, "boot-film", async () =>
      record(variant, "boot-film", await bootOnce(`${out}/${variant}-boot-${Date.now()}.mp4`)),
    );
  if (process.env.LABEL.includes("menu")) {
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, "boot-menu", async () =>
        record(
          variant,
          "boot-menu",
          await bootOnce(`${out}/${variant}-menu-${Date.now()}.mp4`, () =>
            spawn("adb", ["shell", "input tap 45 85"]),
          ),
        ),
      );
    for (let time = 0; time < 3; time += 1)
      await attempt(variant, "boot-nothing-saved", async () => {
        shell(`am force-stop ${APP}`);
        if (time === 0) console.log(shell(`find ${FILES} -name '*.db*'`));
        shell(`find ${FILES} -name 'paseo*.db*' -delete`);
        record(variant, "boot-nothing-saved", await bootOnce(null));
        await sleep(5000);
      });
  }
  // What Android does by itself at night after some days of use: machine code for the whole app.
  shell(`cmd package compile -m speed -f ${APP}`);
  await run("boot-compiled", 5);
  // "final": the empty Android app beside the app of today.
  if (!variant.startsWith("pic") && !(process.env.LABEL.includes("final") && variant === "now"))
    return;
  if (variant.startsWith("pic")) {
    await launch();
    await sleep(9000);
    console.log(shell("logcat -d -s SPEEDTREE:I SPEEDMARK:I ReactNativeJS:V AndroidRuntime:E"));
    // Other colours than on the picture: then it must not show.
    // The app is gone by then, so it cannot save a new picture in the new colours.
    shell("input keyevent HOME");
    await sleep(3000);
    shell(`am force-stop ${APP}`);
    await sleep(1000);
    shell("cmd uimode night yes");
    await run("boot-other-colours", 1);
    shell("cmd uimode night no");
    shell(`cp ${FILES}/last.jpg /data/local/tmp/last.jpg; chmod 644 /data/local/tmp/last.jpg`);
    adb("pull", "/data/local/tmp/last.jpg", `${out}/last.jpg`);
  }
  shell("pm uninstall lab.blank || true");
  adb("install", "/tmp/apk/blank.apk");
  for (const part of ["boot", "boot-compiled"]) {
    if (part === "boot-compiled") shell("cmd package compile -m speed -f lab.blank");
    for (let time = 0; time < 5; time += 1) {
      shell("input keyevent HOME; am force-stop lab.blank");
      await sleep(2000);
      shell(`logcat -c; am start -n ${blank}`);
      await sleep(2000);
      record("blank", part, { steps: startSteps(blank).steps });
    }
  }
}

/** The same letters in an empty Android app with nothing but a text box: the floor on this machine. */
async function blankLetters() {
  shell("input keyevent HOME; am force-stop lab.blank");
  await sleep(1500);
  shell(`am start -n ${blank} --ez letters true`);
  await sleep(3000);
  shell("input tap 280 600");
  await sleep(2500);
  for (const [part, pause] of [
    ["type-long", 0],
    ["type-long-paced", 150],
  ]) {
    shell("logcat -c; dumpsys gfxinfo lab.blank reset");
    for (const letter of "thequickbrownfox") {
      shell(`input text ${letter}`);
      await sleep(pause);
    }
    await sleep(2000);
    const info = shell("dumpsys gfxinfo lab.blank");
    const read = (label) => Number(new RegExp(`${label}: (\\d+)`).exec(info)?.[1] ?? NaN);
    record("blank", part, {
      js: { commits: 0, worst: 0, late: 0, all: 0 },
      cpu: {},
      frames: {
        all: read("Total frames rendered"),
        p50: read("50th percentile"),
        p90: read("90th percentile"),
        p99: read("99th percentile"),
      },
      letters: [...shell("logcat -d -s SPEEDLETTER:I").matchAll(/SPEEDLETTER\s*: (\d+)/g)].map(
        (match) => Number(match[1]),
      ),
    });
  }
  writeFileSync(`${out}/blank-letters.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  shell("am force-stop lab.blank");
}
const paced = process.env.LABEL.includes("boot") && process.env.LABEL.includes("pace");
if (paced) adb("install", "-r", "/tmp/apk/blank.apk");

// "calm": Android's own opening animation almost off. The emulator draws it with the processor, which the app then stands in
// line for. Not 0: the app would take that for "reduce motion".
if (process.env.LABEL.includes("calm"))
  for (const name of ["window_animation_scale", "transition_animation_scale"])
    shell(`settings put global ${name} 0.01`);
const save = () => writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1));
for (let round = 0; round < Number(rounds); round += 1) {
  const inTurn = variants.filter((name) => !name.startsWith("prof"));
  // Another one first in every round: the first and the last of a round do not get the same machine.
  for (const variant of inTurn.map((_, at) => inTurn[(at + round) % inTurn.length])) {
    await session(variant, false).catch((error) =>
      console.log(variant, "SESSION FAILED", error.stack),
    );
    save();
  }
  if (paced)
    await blankLetters().catch((error) => console.log("blank", "LETTERS FAILED", error.stack));
  save();
}
const timed = [...results];
const profiled = variants.filter((name) => rounds === "0" || name.startsWith("prof"));
for (let time = 0; time < (process.env.LABEL.includes("opens") ? 5 : 1); time += 1)
  for (const variant of profiled) {
    await session(variant, true).catch((error) =>
      console.log(variant, "SESSION FAILED", error.stack),
    );
    save();
  }

const median = (list) => {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[sorted.length >> 1]) : "-";
};
if (process.env.LABEL.includes("boot") && !/typing|draw|again/.test(process.env.LABEL)) {
  const names = [
    "process",
    "app-create",
    "native-libraries",
    "app-created",
    "activity-create",
    "activity-created",
    "picture-drawn",
    "chat-drawn",
    "built-before",
    "first-frame",
    "chat-frame",
    "displayed",
    "js",
    "modules",
    "firstCommit",
    "message",
    "uncovered",
    "drawn",
    "fresh",
    "shown",
    "news",
    "workspace-archived-name",
    "board-screen",
    "board-chat-",
  ];
  const table = [
    `| part | build | n | ${names.join(" | ")} |`,
    `|${"---|".repeat(names.length + 3)}`,
  ];
  for (const part of new Set(results.map((row) => row.part)))
    for (const variant of [...variants, "blank", "expo"]) {
      const rows = results.filter((row) => row.part === part && row.variant === variant);
      if (rows.length)
        table.push(
          `| ${part} | ${variant} | ${rows.length} | ${names.map((name) => median(rows.map((row) => row.steps?.[name]))).join(" | ")} |`,
        );
    }
  writeFileSync(`${out}/table.md`, `${table.join("\n")}\n`);
  console.log(table.join("\n"));
  process.exit(0);
}
const lines = [
  "| part | build | n | drawn ms | committed ms | handled ms | quiet ms | JS thread ms | main thread ms | MB | renders | mounts | views |",
  "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
];
for (const part of new Set(timed.map((row) => row.part)))
  for (const variant of variants) {
    const rows = timed.filter((row) => row.part === part && row.variant === variant);
    const counted = results
      .slice(timed.length)
      .filter((row) => row.part === part && row.variant === variant);
    if (rows.length + counted.length === 0) continue;
    const of = (read) => median(rows.map(read));
    const countOf = (key) => median(counted.map((row) => row.react?.[key] ?? NaN));
    const jsThread = (row) => row.cpu?.["mqt_v_js"] ?? row.cpu?.["mqt_js"] ?? NaN;
    lines.push(
      `| ${part} | ${variant} | ${rows.length} | ${of((row) => row.drawn ?? NaN)} | ${of((row) => row.committed ?? NaN)} | ${of((row) => row.handled ?? NaN)} | ${of((row) => row.quiet ?? NaN)} | ${of(jsThread)} | ${of((row) => row.cpu?.main ?? NaN)} | ${of((row) => row.memory ?? NaN)} | ${countOf("renders")} | ${countOf("mounts")} | ${countOf("views")} |`,
    );
  }
for (const variant of variants) {
  const rows = timed.filter((row) => row.part === "changes" && row.variant === variant);
  const of = (key) => median(rows.map((row) => row[key] ?? NaN));
  if (rows.length > 0)
    lines.push(
      "",
      `changes, ${variant}, n ${rows.length}: top file on screen ${of("topDrawn")} ms (in the tree ${of("top")}), first file ${of("first")} ms, all files ${of("committed")} ms, updates ${of("updates")}`,
    );
}
writeFileSync(`${out}/table.md`, `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
process.exit(0);
