// find.mjs: how long finding an old word in a big chat takes, on a phone or an emulator.
//   SERIAL=<adb serial> APP=sh.paseo.speedfind OUT=<folder> node find.mjs
// Needs the app installed, /data/local/tmp/speed on the phone and `host.sh start`. See note8-kit.md.
// Exit: 0 done, 1 something else broke, 2 called wrong, 3 another app is in front, 4 the phone does not take the sign of
// life, 5 the app was stopped, 6 the time is up. Whatever was measured is in OUT every time.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { WebSocketServer } from "./ws/wrapper.mjs";
import { isBusy, readSearch } from "./read.mjs";
import { PORT } from "./words.mjs";

const { SERIAL, APP, OUT } = process.env;
if (!SERIAL || !/^[\w.]+$/.test(APP ?? "") || !OUT) {
  console.error("SERIAL=<adb serial> APP=sh.paseo.speedfind OUT=<folder> node find.mjs");
  process.exit(2);
}
const OLD = ["jasperlune", "hollowspire", "brontalux", "glimmerquay", "kestrelmoor", "ferrowick", "cindervane", "dovetarnish"];
const RECENT = Array(3).fill("marzipanel");
const DRIVER_PORT = 6910;
const FIND_BUTTON = "workspace-header-find-in-chat";
/** Cleaning up takes a few seconds more; all of it stays under 6 minutes. */
const LIMIT_MS = 345_000;
const TRY_MS = 30_000;
const ALIVE = "/data/local/tmp/speed/alive";
const began = Date.now();
const { serverId, workspaceId, agentId } = JSON.parse(readFileSync(new URL("ids.json", import.meta.url), "utf8"));
mkdirSync(OUT, { recursive: true });
const say = (...words) => console.log(`${((Date.now() - began) / 1000).toFixed(1).padStart(6)} s `, ...words);

class Stop extends Error {
  constructor(code, why) {
    super(why);
    this.code = code;
  }
}
/** The first reason to stop wins, and every wait below ends with it. */
let reason = null;
let rejectStopped;
const stopped = new Promise((_, reject) => (rejectStopped = reject));
stopped.catch(() => {});
function stop(code, why) {
  reason ??= new Stop(code, why);
  rejectStopped(reason);
  return reason;
}
const orStopped = (promise) => Promise.race([stopped, promise]);
const sleep = (ms) => orStopped(new Promise((resolve) => setTimeout(resolve, ms)));

/** Runs adb and never throws: { ok, out }. */
const adbRaw = (args, { timeout = 15_000, encoding = "utf8" } = {}) =>
  new Promise((resolve) => {
    execFile("adb", ["-s", SERIAL, ...args], { timeout, encoding, maxBuffer: 1 << 26 }, (error, out, err) =>
      resolve({ ok: !error, out, err: String(err || error?.message || "").trim() }),
    );
  });
async function adb(...args) {
  const { ok, out, err } = await orStopped(adbRaw(args));
  if (!ok) throw stop(4, `adb ${args.join(" ").slice(0, 80)}: ${err}`);
  return out;
}
const shell = (command) => adb("shell", command);

// Reads the window in front on the phone itself, right before the command, in the same call.
const ifInFront = (command, otherwise) =>
  `f=$(dumpsys window | grep mCurrentFocus | grep -v '=null'); ` +
  `if [ -n "$f" ] && [ -z "$(echo "$f" | grep -vF '${APP}')" ]; then ${command}; else ${otherwise}; fi`;
const isRunning = async () => (await shell(`pidof ${APP} || true`)).trim() !== "";
/** Another window is in front: because the app is gone, or because someone opened something. */
async function lostFocus(front) {
  if (!(await isRunning())) return stop(5, "the app is not running any more");
  return stop(3, `another window is in front: ${front.trim() || "none"}`);
}
let inputs = 0;
/** The only way anything is typed, pressed or tapped. */
async function input(what) {
  const answer = await shell(ifInFront(`input ${what} && echo SENT`, 'echo "OTHER $f"'));
  if (answer.includes("OTHER")) throw await lostFocus(answer.replace("OTHER", ""));
  if (!answer.includes("SENT")) throw stop(1, `input ${what}: ${answer}`);
  inputs += 1;
}
async function checkFront() {
  const answer = await shell(ifInFront("echo OURS", 'echo "OTHER $f"'));
  if (!answer.includes("OURS")) throw await lostFocus(answer.replace("OTHER", ""));
}

let lastAlive = 0;
let isMeasuring = false;
async function touchAlive() {
  lastAlive = Date.now();
  const { ok, err } = await adbRaw(["shell", `touch ${ALIVE}`], { timeout: 8000 });
  if (!ok && !reason) throw stop(4, `no sign of life on the phone: ${err}`);
}
// Between tries when it can be, so that it does not take time from a try; never later than 24 s.
const aliveTimer = setInterval(() => {
  const age = Date.now() - lastAlive;
  if (!reason && age > (isMeasuring ? 22_000 : 12_000)) touchAlive().catch(() => {});
}, 1000);

const server = new WebSocketServer({ port: DRIVER_PORT, host: "127.0.0.1" });
let phone = null;
let onHello;
const hello = new Promise((resolve) => (onHello = resolve));
const answers = new Map();
let nextId = 1;
server.on("error", (error) => stop(1, `port ${DRIVER_PORT}: ${error.message}`));
server.on("connection", (socket) => {
  phone = socket;
  socket.on("error", () => {});
  socket.on("close", async () => {
    if (reason) return;
    // Its process ends a moment after its line.
    await sleep(700);
    stop((await isRunning()) ? 1 : 5, "the app stopped");
  });
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello) return onHello();
    const answer = answers.get(message.id);
    answers.delete(message.id);
    if (message.error) answer?.reject(new Error(message.error));
    else answer?.resolve(message.value);
  });
});
async function ask(name, args) {
  const id = nextId++;
  const answer = new Promise((resolve, reject) => answers.set(id, { resolve, reject }));
  phone.send(JSON.stringify({ id, name, args }));
  let timer;
  let isLate = false;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      isLate = true;
      resolve(null);
    }, 10_000);
  });
  const value = await orStopped(Promise.race([answer, late]));
  clearTimeout(timer);
  if (!isLate) return value;
  // An app behind another one is frozen.
  throw await fail(`${name}: the app gives no answer`);
}
/** Something did not happen. When another app is in front, that is why. */
async function fail(why) {
  await checkFront();
  return stop(1, why);
}
/** The value of `test`, or null after `seconds`. */
async function until(test, seconds, every = 200) {
  for (const end = Date.now() + seconds * 1000; ; ) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}
async function must(what, test, seconds) {
  const value = await until(test, seconds);
  if (value) return value;
  await checkFront();
  say("on the screen:", (await ask("names")).join(" | "));
  throw await fail(`waited ${seconds} s for ${what}`);
}

const device = {};
const tries = [];
const middle = (numbers) => {
  const sorted = numbers.toSorted((a, b) => a - b);
  const half = sorted.length / 2;
  return sorted.length === 0 ? null : (sorted[Math.floor(half)] + sorted[Math.ceil(half) - 1]) / 2;
};
const ms = (value) => (value === null || value === undefined ? "-" : String(Math.round(value)));
function table(kind, title, planned) {
  const all = tries.filter((entry) => entry.kind === kind);
  const good = all.filter(({ result }) => result !== "typed wrong");
  const found = good.flatMap(({ found: value }) => (value === null ? [] : [value]));
  const rows = all.map((entry) =>
    entry.result === "typed wrong"
      ? `| ${entry.word} | typed wrong: "${entry.typed}" | - | - | - | - |`
      : `| ${entry.word} | ${ms(entry.found)} | ${ms(entry.count)} | ${entry.status} | ${entry.onScreen ? "yes" : "no"} | ${entry.moves ?? "-"} |`,
  );
  return [
    `## ${title}`,
    "",
    "| word | ms last letter to match in clear view | ms to the count | count | on the screen at the end | moves after first seen |",
    "|---|---:|---:|---|---|---:|",
    ...rows,
    "",
    `Middle ${ms(middle(found))} ms, slowest ${ms(found.length > 0 ? Math.max(...found) : null)} ms, ` +
      `${good.filter(({ onScreen }) => onScreen).length} of ${planned} on the screen.`,
    "",
  ];
}
function write(end) {
  const seconds = Math.round((Date.now() - began) / 1000);
  writeFileSync(`${OUT}/find.json`, JSON.stringify({ app: APP, end, seconds, inputs, device, tries }, null, 1));
  const text = [
    "# An old word in a big chat",
    "",
    `${device.model ?? SERIAL}, Android ${device.android ?? "?"}, ${device.pixels ?? "?"} px, ${APP}. ` +
      `${end ? `Ended with ${end.code}: ${end.why}.` : "Still running."} ${seconds} s.`,
    "",
    ...table("old", "Old words, not loaded on the phone", OLD.length),
    ...table("recent", "A word in the last messages", RECENT.length),
  ].join("\n");
  writeFileSync(`${OUT}/find.md`, text);
  return text;
}

/** Where the header ends, in dp: the first view around the find button that is as wide as the screen. */
async function headerBottom() {
  const { width, height } = device.screen;
  const views = await ask("around", { testID: FIND_BUTTON });
  const header = views.find((box) => box && box[2] >= width * 0.9 && box[3] < height * 0.4);
  if (!header) throw await fail(`no header around the find button: ${JSON.stringify(views)}`);
  return header[1] + header[3];
}
async function tap(what, target) {
  const [[x, y, width, height]] = await must(what, async () => {
    const boxes = await ask("boxes", target);
    return boxes.length > 0 && boxes;
  }, 10);
  const { ratio } = device.screen;
  await input(`tap ${Math.round((x + width / 2) * ratio)} ${Math.round((y + height / 2) * ratio)}`);
}
async function openFind() {
  await tap("the find button", { testID: FIND_BUTTON });
  await must("the find field", async () => (await ask("field")) !== null, 10);
  // The bar rides on the keyboard.
  const isUp = async () => {
    const [bar] = await ask("boxes", { testID: "chat-find-bar" });
    return bar && bar[1] + bar[3] < device.screen.height * 0.8;
  };
  const keyboard = Boolean(await until(isUp, 6));
  if (!keyboard) say("no keyboard came up");
  await sleep(800);
  const text = await ask("field");
  if (text !== "") throw await fail(`the find field is not empty: ${text}`);
  return keyboard;
}
/** Never with Back: that closes the keyboard, and then the app instead of find. */
async function closeFind() {
  // Find keeps its word and would look for it again as soon as it opens, so the field is emptied first.
  const isEmpty = async () => (await ask("field")) === "";
  await input("keycombination 113 29"); // Ctrl+A
  await input("keyevent 67");
  if (!(await until(isEmpty, 2))) {
    const { length } = await ask("field");
    await input(`keyevent ${Array(length).fill(67).join(" ")}`);
    await must("an empty find field", isEmpty, 3);
  }
  await tap("the close button", { label: "Close Find" });
  await must("find to close", async () => (await ask("field")) === null, 6);
}
async function goToEnd() {
  const button = { testID: "scroll-to-bottom-button" };
  await sleep(500);
  for (let left = 3; (await ask("boxes", button)).length > 0; left -= 1) {
    if (left === 0) throw await fail("the chat does not go to its end");
    // Pressed inside the app: it is no part of the time, and each tap less is a tap less on a real phone.
    await ask("press", button);
    await until(async () => (await ask("boxes", button)).length === 0, 4);
  }
  await sleep(1500);
}
async function picture(name) {
  const { ok, out } = await orStopped(
    adbRaw(["exec-out", ifInFront("screencap -p", "echo OTHER")], { encoding: "buffer" }),
  );
  if (ok && out.subarray(1, 4).toString() === "PNG") writeFileSync(`${OUT}/${name}.png`, out);
  else await checkFront();
}

async function once(kind, word) {
  await touchAlive();
  const keyboard = await openFind();
  const top = await headerBottom();
  await ask("arm", { word, headerBottom: top });
  isMeasuring = true;
  await input(`text ${word}`);
  const isTyped = await until(async () => (await ask("field")) === word, 3, 100);
  if (!isTyped) {
    const typed = await ask("field");
    tries.push({ kind, word, result: "typed wrong", typed, keyboard });
    say(word, "typed wrong:", typed);
  } else {
    let read;
    const settled = await until(async () => {
      read = await ask("read");
      const status = read.log.at(-1)?.status;
      return read.startLast && status && !isBusy(status) && read.quiet > 3000;
    }, TRY_MS / 1000, 300);
    const { startLast, log } = read;
    const { first, count, status } = readSearch({ start: startLast, log });
    const from = first === null ? -1 : log.findIndex(({ t }) => t >= startLast + first);
    const moves =
      from === -1 ? null : log.slice(from + 1).filter((now, i) => Math.abs(now.y - log[from + i].y) > 1 || !now.seen).length;
    const typed = await ask("field");
    tries.push({
      kind, word, result: settled ? "ok" : "not settled", typed, keyboard, headerBottom: top,
      found: first, count, status, onScreen: log.at(-1)?.seen === true, moves, startLast, log,
    });
    say(word, `found ${ms(first)} ms, count ${ms(count)} ms "${status}", on the screen ${log.at(-1)?.seen === true}, moves ${moves}${settled ? "" : ", not settled"}`);
  }
  await ask("disarm");
  isMeasuring = false;
  write(null);
  if (kind === "old" && tries.at(-1).onScreen) {
    if (!device.firstPicture) await picture((device.firstPicture = `first-${word}`));
    else if (word === OLD.at(-1)) await picture(`last-${word}`);
  }
  await closeFind();
  await goToEnd();
  return isTyped;
}

async function main() {
  await touchAlive();
  if (!(await shell(`pm path ${APP} || true`)).includes("package:")) throw stop(2, `${APP} is not on the phone`);
  // Without it the app's first start puts Android's question about notifications in front of the chat.
  if (!(await shell(`dumpsys package ${APP}`)).includes("android.permission.POST_NOTIFICATIONS: granted=true"))
    throw stop(2, `${APP} may not send notifications; install it with: adb install -r -g speedfind.apk`);
  const facts = await shell(
    "getprop ro.product.model; getprop ro.build.version.release; wm size | tail -n 1; wm density | tail -n 1",
  );
  const [model, android, size, density] = facts.trim().split(/\r?\n/);
  Object.assign(device, { model, android, pixels: `${size.split(": ")[1]} at ${density.split(": ")[1]}` });
  say(model, "Android", android, device.pixels);
  if (!server.address()) await sleep(500);
  await shell(`am force-stop ${APP}`);
  await adb("reverse", `tcp:${DRIVER_PORT}`, `tcp:${DRIVER_PORT}`);
  await adb("reverse", `tcp:${PORT}`, `tcp:${PORT}`);
  await sleep(500);
  await shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello.then(() => true), sleep(60_000)]))) throw await fail("the app never said hello");
  say("the app is up");
  await sleep(3000);
  await checkFront();
  device.screen = await ask("screen");
  if (Math.abs(device.screen.ratio * 160 - Number(density.split(": ")[1])) > 1)
    say(`the app draws ${device.screen.ratio} px per dp, the phone says ${density}`);
  await ask("addHost", { serverId, endpoint: `localhost:${PORT}` });
  await sleep(3000);
  const chat = { serverId, workspaceId };
  let shown = false;
  for (let left = 5; !shown && left > 0; left -= 1) {
    await ask("go", chat);
    shown = await until(() => ask("isChatShown", { agentId }), 10);
  }
  if (!shown) await must("the chat", () => ask("isChatShown", { agentId }), 1);
  say("the chat is open");
  await sleep(4000);
  await goToEnd();
  for (const [kind, words] of [
    ["old", OLD],
    ["recent", RECENT],
  ])
    for (const word of words) {
      if (kind === "recent" && Date.now() - began > LIMIT_MS - 25_000) {
        say("no time left for", word);
        continue;
      }
      // One more go for a word that the keyboard changed.
      if (!(await once(kind, word))) await once(kind, word);
    }
}

const limit = setTimeout(() => stop(6, "the time is up"), LIMIT_MS);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(1, signal));
process.on("unhandledRejection", (error) => stop(1, String(error?.stack ?? error)));
let end = { code: 0, why: "all tries done" };
try {
  await orStopped(main());
} catch (error) {
  const why = reason ?? stop(1, String(error?.stack ?? error));
  end = { code: why.code, why: why.message };
}
reason ??= new Stop(end.code, end.why);
clearTimeout(limit);
clearInterval(aliveTimer);
say("stopping:", end.why);
for (const args of [
  ["shell", `am force-stop ${APP}`],
  ["reverse", "--remove", `tcp:${DRIVER_PORT}`],
  ["reverse", "--remove", `tcp:${PORT}`],
]) {
  const { ok, err } = await adbRaw(args, { timeout: 4000 });
  if (!ok) say(`could not ${args.join(" ")}: ${err}`);
}
console.log(`\n${write(end)}`);
say(`exit ${end.code}, inputs sent ${inputs}`);
process.exit(end.code);
