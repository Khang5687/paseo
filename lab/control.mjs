// Lab only. Walks the app in the emulator and takes the pictures. 
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats, agents } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);
const picture = (name) =>
  writeFileSync(
    `${OUT}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
const answers = new Map();
server.on("connection", (socket) => {
  phone = socket;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello) return onHello(true);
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
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 30_000);
  });
async function press(testID, left = 30) {
  try {
    return await ask("press", { testID });
  } catch (error) {
    if (left === 0) throw error;
    await sleep(1000);
    return press(testID, left - 1);
  }
}
async function launch() {
  shell(`am force-stop ${APP}`);
  await sleep(1500);
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", "tcp:6812");
  const hello = new Promise((resolve) => (onHello = resolve));
  shell("cmd statusbar collapse");
  shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello, sleep(90_000)]))) throw new Error("the app never said hello");
  await sleep(6000);
}


let dp = 1;
const px = (value) => Math.round(value * dp);
async function found(pattern, by = "testID", left = 20) {
  const views = (await ask("boxes", { pattern, by })).filter(({ box }) => box?.[2] > 0);
  if (views.length > 0 || left === 0) return views;
  await sleep(700);
  return found(pattern, by, left - 1);
}
async function boxOf(pattern, by, left) {
  const [view] = await found(pattern, by, left);
  if (!view) throw new Error(`${pattern} is not on the screen`);
  return view.box;
}
const middle = ([x, y, w, h]) => `${px(x + w / 2)} ${px(y + h / 2)}`;
/** A real finger on the middle of a view. */
const tap = async (pattern, by) => shell(`input tap ${middle(await boxOf(pattern, by))}`);
const keys = (words) => shell(`input text ${words.replaceAll(" ", "%s")}`);
const back = () => shell("input keyevent 4");
const keyboardIsUp = () => /mInputShown=true/.test(shell("dumpsys input_method"));
const INPUT = "^message-input-root$";
const SEND = "^Send (message|and steer|and interrupt)$";
const STOP = "^Stop agent$";


const LONG = "A long chat about pictures";
const PILLS = "Many pills";
const say = (...words) => console.log(...words.map((w) => (typeof w === "string" ? w : JSON.stringify(w))));
const failures = [];
async function attempt(name, run) {
  try {
    await run();
  } catch (error) {
    failures.push(name);
    say(name, "FAILED", String(error.message).slice(0, 500));
    picture(`${name}-failed`);
    say(adb("logcat", "-d", "-t", "30", "-s", "ReactNativeJS:E", "AndroidRuntime:E"));
  }
}
const chat = (title) => ask("go", { serverId, workspaceId: chats[title] });
const swipe = (from, to, ms) => shell(`input swipe ${px(180)} ${px(from)} ${px(180)} ${px(to)} ${ms}`);
async function install(variant) {
  shell(`pm uninstall ${APP} || true`);
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  await launch();
  await ask("addHost", { serverId, endpoint: "localhost:6812" });
  await sleep(6000);
}
async function pictures(variant) {
  for (const theme of ["dark", "light"]) {
    shell(`cmd uimode night ${theme === "dark" ? "yes" : "no"}`);
    await sleep(3000);
    for (const skin of ["bright", "dark", "off"]) {
      const name = (part) => `${part}-${theme}-${skin}-${variant}`;
      await attempt(name("shots"), async () => {
        await ask("skin", { skin });
        await chat(LONG);
        await sleep(4000);
        picture(name("end"));
        // Slowly, so no fling follows.
        swipe(300, 520, 1500);
        await sleep(1500);
        picture(name("header"));
        if (skin !== "off") {
          await ask("find", { serverId, agentId: agents[LONG] });
          await sleep(1500);
          keys("words");
          await sleep(2500);
          picture(name("find"));
          back();
          await sleep(1000);
          await tap("^Close Find$", "accessibilityLabel");
          await sleep(1000);
          picture(name("find-no-keyboard"));
          const [x, y] = await boxOf(INPUT);
          shell(`input tap ${px(x + 60)} ${px(y + 24)}`);
          await sleep(2500);
          picture(name("keyboard"));
          // Drawn again with the keyboard up, so the fade sits where the header is now.
          swipe(150, 200, 600);
          await sleep(1000);
          back();
          await sleep(1500);
          picture(name("after-keyboard"));
          shell(`input tap ${px(x + 60)} ${px(y + 24)}`);
          await sleep(2000);
          keys("hello");
          await sleep(1000);
          const typed = keyboardIsUp();
          await tap("^Fullscreen$", "accessibilityLabel");
          await sleep(2000);
          const full = keyboardIsUp();
          picture(name("fullscreen"));
          await tap("^Exit fullscreen$", "accessibilityLabel");
          await sleep(2000);
          say("KEYBOARD", name("focus"), { typed, full, left: keyboardIsUp() });
          picture(name("fullscreen-left"));
          shell("input keyevent --longpress 67 67 67 67 67 67");
          if (keyboardIsUp()) back();
          await sleep(1000);
        }
        await chat(PILLS);
        await sleep(4000);
        picture(name("pills"));
        const row = (await found("^composer-track-scroll$", "testID", 5))[0]?.box;
        say(name("pills"), "row", row);
        if (row) {
          const y = px(row[1] + row[3] / 2);
          shell(`input swipe ${px(300)} ${y} ${px(250)} ${y} 800`);
          await sleep(1500);
          picture(name("pills-middle"));
          shell(`input swipe ${px(300)} ${y} ${px(40)} ${y} 300`);
          await sleep(1500);
          picture(name("pills-end"));
          shell(`input swipe ${px(40)} ${y} ${px(320)} ${y} 200`);
        }
      });
    }
  }
}
async function frames(variant, round) {
  shell("cmd uimode night yes");
  await sleep(2000);
  for (const skin of ["bright", "off"]) {
    await attempt(`frames-${variant}-${skin}-${round}`, async () => {
      await ask("skin", { skin });
      await chat(LONG);
      await sleep(4000);
      swipe(200, 700, 200);
      await sleep(3000);
      shell(`dumpsys gfxinfo ${APP} reset`);
      for (let i = 0; i < 6; i += 1) {
        swipe(200, 700, 250);
        await sleep(1200);
        swipe(700, 200, 250);
        await sleep(1200);
      }
      const info = shell(`dumpsys gfxinfo ${APP}`);
      const read = (label) => Number(new RegExp(`${label}: (\\d+)`).exec(info)?.[1] ?? NaN);
      say("FRAMES", variant, skin, round, {
        all: read("Total frames rendered"),
        janky: read("Janky frames"),
        p50: read("50th percentile"),
        p90: read("90th percentile"),
        p95: read("95th percentile"),
        p99: read("99th percentile"),
        gpu50: read("50th gpu percentile"),
        gpu90: read("90th gpu percentile"),
      });
    });
  }
}
shell("settings put secure show_ime_with_hard_keyboard 1");
shell("wm size 1080x2376");
shell("wm density 480");
dp = 3;
await sleep(2000);
for (const variant of ["before", "after"]) {
  await install(variant);
  await pictures(variant);
}
for (const round of [1, 2, 3])
  for (const variant of round % 2 ? ["before", "after"] : ["after", "before"]) {
    await install(variant);
    await frames(variant, round);
  }
say("failures:", failures);
process.exit(failures.length > 0 ? 1 : 0);
