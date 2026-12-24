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

/** Taps the message box and types, with the phone's own keyboard up. `_` is a space. */
async function type(words) {
  const [input] = await ask("boxes", { pattern: "^message-input-root$" });
  const dp = Number(shell("wm density").match(/Override density: (\d+)/)[1]) / 160;
  const [x, y] = input.box;
  shell(`input tap ${Math.round((x + 60) * dp)} ${Math.round((y + 24) * dp)}`);
  await sleep(2500);
  // A draft from the size before.
  shell("input keycombination 113 29");
  shell("input keyevent 67");
  shell(`input text ${words.replaceAll("_", "%s")}`);
}
/** The pick stays from one screen to the next, and then there is nothing to press. */
const pick = () => press("open-question-Q901-pick", 6).catch(() => {});
/** Presses the first view whose test ID matches. */
async function pressLike(pattern) {
  const [found] = await ask("boxes", { pattern });
  if (!found) throw new Error(`nothing called ${pattern}`);
  await press(found.id);
}
/** Texts squeezed to a few letters a line, and texts that start on the screen and end off it. */
function faults(texts, width) {
  return texts.filter(
    ({ words, box: [x, , w, h] }) =>
      (w > 0 && w < 60 && h > 60 && words.length > 4) || (x >= 0 && x < width && x + w > width + 1),
  );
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
  "needs-you-picked": async () => {
    await ask("route", { path: "/needs-you" });
    await pick();
  },
  "needs-you-end": async () => {
    await ask("route", { path: "/needs-you" });
    await sleep(3000);
    for (let i = 0; i < 3; i += 1) shell("input swipe 60 1100 60 300 500");
  },
  // The board paints late on this emulator.
  board: () => ask("route", { path: "/board" }).then(() => sleep(12_000)),
  "board-rows": async () => {
    await ask("route", { path: "/board" });
    await sleep(12_000);
    for (let i = 0; i < 2; i += 1) shell("input swipe 60 1700 60 700 600");
  },
  "board-picked": async () => {
    await ask("route", { path: "/needs-you" });
    await pick();
    await ask("route", { path: "/board" });
    await sleep(12_000);
  },
  chat: () => chat("School manager"),
  "chat-typed": async () => {
    await chat("School manager");
    await sleep(3000);
    await type("Send_it_tonight,_please._The_email_is_in_Drafts");
  },
  "chat-busy": async () => {
    await chat("Long build");
    await sleep(3000);
    await type("And_then_the_tests");
  },
  "chat-menu": async () => {
    await chat("School manager");
    await press("workspace-header-menu-trigger");
  },
  questions: async () => {
    await chat("Login page");
    await press("open-questions-pill");
  },
  "questions-picked": async () => {
    await chat("Login page");
    await press("open-questions-pill");
    await pick();
  },
  sidebar: async () => {
    await chat("School manager");
    await sleep(2000);
    await press("menu-button");
  },
  settings: () => ask("route", { path: "/settings" }),
  "settings-general": () => ask("route", { path: "/settings/general" }),
  "settings-appearance": () => ask("route", { path: "/settings/appearance" }),
  "settings-notifications": () => ask("route", { path: "/settings/notifications" }),
};
// Last, because they take the command off the School manager's to-do.
const SKIP = "^needs-you-todo-skip-t";
const SKIP_SCREENS = {
  skipped: async () => {
    await ask("route", { path: "/needs-you" });
    await sleep(3000);
    if ((await ask("texts")).some(({ words }) => words.startsWith("Skipped C21"))) return;
    await pressLike(SKIP);
    await press("needs-you-todo-skip-panel-send");
    await sleep(6000);
  },
  "skip-again": async () => {
    await ask("route", { path: "/needs-you" });
    await sleep(3000);
    await pressLike(SKIP);
  },
  "board-skipped": SCREENS["board-rows"],
};
// [width in dp, text size]; the picture is 1080 x 2376, as on the owner's OnePlus 12.
const SIZES = [
  [360, 1.3],
  [320, 1.3],
  [360, 1],
  [412, 1],
];
const boxes = {};
const failures = [];
for (const variant of variants) {
  shell(`pm uninstall ${APP} || true`);
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  shell("wm size 1080x2376");
  shell("cmd uimode night yes");
  let hasHost = false;
  // Before: big text only, that is where the faults are.
  const sizes = variant.startsWith("before") ? SIZES.slice(0, 2) : SIZES;
  const passes = sizes.map((size) => [size, SCREENS]);
  if (!variant.startsWith("before")) {
    passes.push([SIZES[0], SKIP_SCREENS], [SIZES[3], SKIP_SCREENS]);
  }
  for (const [[width, scale], screens] of passes) {
    shell(`wm density ${Math.round((1080 / width) * 160)}`);
    shell(`settings put system font_scale ${scale}`);
    await sleep(2000);
    for (const [screen, open] of Object.entries(screens)) {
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
        console.log(name, "FAULTS", JSON.stringify(faults(await ask("texts"), width)));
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
