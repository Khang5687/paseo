// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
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
/** The screen may still be on its way. */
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

const ROWS = "^(chat|needs-you)-todo-|^board-(todo|big)-|^board-question-|^board-clock|^plugin";
const chat = (title) => ask("go", { serverId, workspaceId: chats[title] });
const SCREENS = {
  card: async () => {
    await chat("School manager");
    await press("waiting-commands-pill");
  },
  steps: async () => {
    await chat("theLink");
    await press("waiting-commands-pill");
  },
  "needs-you": () => ask("route", { path: "/needs-you" }),
  // The board paints late on this emulator.
  board: () => ask("route", { path: "/board" }).then(() => sleep(12_000)),
  "board-rows": async () => {
    await ask("route", { path: "/board" });
    await sleep(12_000);
    for (let i = 0; i < 2; i += 1) shell("input swipe 60 1700 60 700 600");
  },
  plugins: () => ask("route", { path: "/plugins" }),
};
// [width in dp, text size]; the picture is 1080 x 2376, as on the owner's OnePlus 12.
const SIZES = [
  [360, 1],
  [412, 1],
  [360, 1.3],
  [320, 1.3],
];
const boxes = {};
const failures = [];
for (const variant of variants) {
  shell(`pm uninstall ${APP} || true`);
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  shell("wm size 1080x2376");
  shell("cmd uimode night yes");
  let hasHost = false;
  for (const [width, scale] of SIZES) {
    shell(`wm density ${Math.round((1080 / width) * 160)}`);
    shell(`settings put system font_scale ${scale}`);
    await sleep(2000);
    for (const [screen, open] of Object.entries(SCREENS)) {
      const name = `${variant}-${width}${scale === 1 ? "" : `-text${scale}`}-${screen}`;
      try {
        await launch();
        if (!hasHost) {
          await ask("addHost", { serverId, endpoint: "localhost:6812" });
          hasHost = true;
          await sleep(6000);
        }
        await open();
        await sleep(4000);
        picture(name);
        boxes[name] = await ask("boxes", { pattern: ROWS });
        console.log(name, JSON.stringify(boxes[name]));
      } catch (error) {
        failures.push(name);
        console.log(name, "FAILED", error.message.slice(0, 600));
        picture(`${name}-failed`);
      }
      writeFileSync(`${OUT}/boxes.json`, JSON.stringify(boxes, null, 1));
    }
  }
}
process.exit(failures.length > 0 ? 1 : 0);
