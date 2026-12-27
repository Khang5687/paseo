// Lab only. control.mjs <variant>: films the queue's pill and its sheet, by finger.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { connect } from "/tmp/lab/host.mjs";

const [variant] = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const DP = 3;
const { serverId, chats, agents } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const host = await connect(`${process.cwd()}/packages/client/dist/daemon-client.js`);
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);
const picture = (name) =>
  writeFileSync(
    `${OUT}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );

/** The phone reaches the host through here, `lag` ms later each way. */
let lag = 0;
function slowly(from, to) {
  let last = Promise.resolve();
  from.on("data", (data) => {
    const due = Date.now() + lag;
    last = last.then(async () => {
      const left = due - Date.now();
      if (left > 0) await sleep(left);
      if (!to.destroyed) to.write(data);
    });
  });
  from.on("close", () => void last.then(() => to.destroy()));
  from.on("error", () => to.destroy());
}
net
  .createServer((phone) => {
    const up = net.connect(6812, "127.0.0.1");
    slowly(phone, up);
    slowly(up, phone);
  })
  .listen(6815, "127.0.0.1");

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

const visible = async (pattern) =>
  (await ask("boxes", { pattern })).filter(({ box }) => box?.[2] > 0 && box?.[3] > 0);
/** By test ID, or by what a screen reader says: "a11y:Send message". */
async function box(pattern, nth = 0) {
  for (let left = 60; left > 0; left -= 1) {
    const found = await visible(`^(${pattern})$`);
    if (found.at(nth)) return found.at(nth).box;
    await sleep(250);
  }
  throw new Error(`nothing called ${pattern}`);
}
const has = async (pattern) => (await visible(`^(${pattern})$`)).length > 0;
const until = async (what, check) => {
  for (let left = 60; left > 0; left -= 1) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error(`never: ${what}`);
};
const middle = ([x, y, w, h]) => [Math.round((x + w / 2) * DP), Math.round((y + h / 2) * DP)];
async function tap(pattern, nth) {
  const [x, y] = middle(await box(pattern, nth));
  shell(`input tap ${x} ${y}`);
}
async function tapMessageBox() {
  const [x, y] = await box("message-input-root");
  shell(`input tap ${(x + 60) * DP} ${(y + 24) * DP}`);
}
const swipe = (x1, y1, x2, y2, ms) =>
  shell(`input swipe ${x1 * DP} ${y1 * DP} ${x2 * DP} ${y2 * DP} ${ms}`);
/** Holds, then drags, then lets go. */
async function holdAndDrag(from, to) {
  const [x, y] = middle(from);
  const [, end] = middle(to);
  shell(`input motionevent DOWN ${x} ${y}`);
  await sleep(500);
  for (let step = 1; step <= 14; step += 1) {
    shell(`input motionevent MOVE ${x} ${Math.round(y + ((end - y) * step) / 14)}`);
    await sleep(30);
  }
  await sleep(400);
  picture(`${variant}-dragging`);
  shell(`input motionevent UP ${x} ${end}`);
}
const type = async (words) => {
  shell(`input text '${words.replaceAll(" ", "%s")}'`);
  await sleep(700);
};
const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");
const words = async () => (await ask("texts")).map((text) => text.words);
const queue = (chat, text) => host.sendAgentMessage(agents[chat], text, { activeTurnBehavior: "queue" });
const note = (n) =>
  `<system-agent-home kind="script">\nFrom the post card: The change to his post on XDA ("Throwback32 build ${n}") is out. The link is in the post file.\n</system-agent-home>`;

let started = 0;
let failed = false;
const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;
const say = async (name) => {
  picture(`${variant}-${name}`);
  const rows = await visible("^(composer-queue-.*|composer-track-scroll|message-input-root|a11y:(Queue|Send|Pause|Resume).*)$");
  console.log(name, seconds(), "keyboard", keyboardUp(), JSON.stringify(rows.map(({ id, box: b }) => [id, ...b])));
};
const film = async (name, act) => {
  shell("rm -f /sdcard/film.mp4");
  const recorder = spawn(
    "adb",
    ["shell", "screenrecord --size 720x1584 --bit-rate 8000000 --time-limit 170 /sdcard/film.mp4"],
    { stdio: "ignore" },
  );
  const over = new Promise((resolve) => recorder.on("exit", resolve));
  await sleep(1200);
  started = Date.now();
  console.log(`== ${name}`);
  try {
    await act();
  } catch (error) {
    failed = true;
    console.log(name, "FAILED", seconds(), error.stack?.slice(0, 500));
    console.log(JSON.stringify(await words().catch(String)).slice(0, 1500));
    picture(`${variant}-${name}-failed`);
  }
  lag = 0;
  await sleep(800);
  shell("pkill -INT screenrecord || true");
  await over;
  await sleep(500);
  adb("pull", "/sdcard/film.mp4", `${OUT}/${variant}-${name}.mp4`);
};
const chatTop = async () => {
  const rows = await visible("^(user-message|assistant-message)$");
  return JSON.stringify(rows.map(({ id, box: b }) => [id[0], b[1]]));
};
/** Sends what is in the message box and writes down each change of the chat and the pills. */
async function sendAndWatch(label, ms = 7000) {
  const pillBefore = await words();
  const [x, y] = middle(await box("a11y:(Queue|Send) message"));
  console.log(label, "chat before", await chatTop(), "queue words", JSON.stringify(pillBefore.filter((w) => /queued|Next:|Paused/.test(w))));
  shell(`input tap ${x} ${y}`);
  const at = Date.now();
  let last = "";
  while (Date.now() - at < ms) {
    const pills = (await visible("^composer-queue-(notes-)?pill$")).map(({ id, box: b }) => [id, ...b]);
    const now = JSON.stringify([pills, (await words()).filter((w) => /queued|Next:|Paused/.test(w)), await chatTop()]);
    if (now !== last) console.log(label, `+${Date.now() - at} ms`, now);
    last = now;
    await sleep(60);
  }
}
/** Swipes the sheet down from a row of the list. The emulator is slow, so it says what it took. */
const closeByList = async () => {
  const [x, y, w] = await box("composer-queue-list|composer-queue-notes");
  const at = x + w / 2 - 40;
  const ways = {
    "swipe 250 ms": () => swipe(at, y + 3, at, 798, 250),
    "swipe 120 ms": () => swipe(at, y + 3, at, 798, 120),
    "swipe 700 ms": () => swipe(at, y + 3, at, 798, 700),
    "steps": async () => {
      const px = Math.round(at * DP);
      shell(`input motionevent DOWN ${px} ${(y + 3) * DP}; for i in 1 2 3 4 5 6 7 8; do input motionevent MOVE ${px} $((${(y + 3) * DP} + i * ${Math.round(((798 - y - 3) * DP) / 8)})); done; input motionevent UP ${px} ${798 * DP}`);
    },
  };
  for (const [name, act] of Object.entries(ways)) {
    await act();
    for (let left = 10; left > 0; left -= 1) {
      if (!(await has("composer-queue-panel"))) {
        console.log("closed by", name);
        return;
      }
      await sleep(250);
    }
    console.log("still open after", name);
  }
  throw new Error("no swipe from the list closes the sheet");
};
async function tapWords(wanted) {
  for (let left = 40; left > 0; left -= 1) {
    const found = (await ask("texts")).find((text) => text.words === wanted && text.box[2] > 0);
    if (found) {
      const [x, y] = middle(found.box);
      shell(`input tap ${x} ${y}`);
      return;
    }
    await sleep(250);
  }
  throw new Error(`no words ${wanted}`);
}
const openList = async () => {
  await tap("composer-queue-pill|composer-queue-notes-pill");
  await box("composer-queue-panel");
  await sleep(1200);
};
const go = async (chat) => {
  if (keyboardUp()) shell("input keyevent 4");
  await sleep(800);
  await host.sendAgentMessage(agents[chat], "Hold a running shell tool call for 900000ms");
  await ask("go", { serverId, workspaceId: chats[chat] });
  await sleep(5000);
};

try {
  shell(`pm uninstall ${APP} || true`);
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  shell("wm size 1080x2376");
  shell("wm density 480");
  shell("cmd uimode night yes");
  shell("settings put secure show_ime_with_hard_keyboard 1");
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", "tcp:6815");
  const hello = new Promise((resolve) => (onHello = resolve));
  shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello, sleep(90_000)]))) throw new Error("the app never said hello");
  await sleep(6000);
  await ask("addHost", { serverId, endpoint: "localhost:6812" });
  await sleep(6000);
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 16, sendBehavior: "queue" } });
  await ask("skin", { skin: "off" });

  // A slow line, the keyboard open: the pill counts at the tap and the chat does not jump.
  await go("Slow");
  await film("a-slow-line", async () => {
    await say("a1-chat");
    await tapMessageBox();
    await until("the keyboard is up", keyboardUp);
    await sleep(1500);
    await type("Add the battery fix");
    await say("a2-typed");
    lag = 2500;
    await sleep(500);
    await sendAndWatch("first message");
    await say("a3-one-queued");
    await type("Then check the links");
    await sendAndWatch("second message");
    await say("a4-two-queued");
    lag = 0;
    await sleep(3000);
    shell("input keyevent 4");
    await sleep(1500);
    await say("a5-keyboard-closed");
    await tapMessageBox();
    await sleep(2000);
    await say("a6-keyboard-open-again");
    shell("input keyevent 4");
    await sleep(1500);
  });

  await go("List");
  await queue("List", "Also tell them the battery fix is in this build.");
  await queue("List", "Then check the links in the first post and fix the ones that point at the old build, please, all of them.");
  await queue("List", "Last: make a short changelog.");
  await queue("List", note(1));
  await sleep(2500);
  await film("b-the-list", async () => {
    await say("b1-pill");
    await openList();
    await say("b2-open");
    await holdAndDrag(await box("composer-queue-drag-.*", 1), await box("composer-queue-drag-.*", 0));
    await sleep(1500);
    await say("b3-second-is-first");
    console.log("order", JSON.stringify((await words()).filter((w) => /^(Also tell|Then check|Last:)/.test(w))));
    await tap("composer-queue-pause-toggle");
    await sleep(1500);
    await say("b4-paused");
    await closeByList();
    await sleep(800);
    await say("b5-closed-by-swipe");
    await openList();
    await tap("composer-queue-pause-toggle");
    await sleep(1200);
    await tap("composer-queue-menu-.*", 1);
    await sleep(1200);
    await say("b6-row-menu");
    await tapWords("Edit queued message");
    await sleep(2500);
    await say("b7-edit");
    console.log("box", JSON.stringify((await words()).slice(-12)));
    await tapMessageBox();
    await until("the keyboard is up", keyboardUp);
    await sleep(1200);
    await type(" and say thanks");
    await sleep(3000);
    await sendAndWatch("the edited one goes back", 3000);
    await openList();
    await until("the keyboard is gone", () => !keyboardUp());
    await sleep(800);
    await say("b8-back-in-the-list");
    const before = await words();
    await tap("a11y:Send queued message now|a11y:Send queued message", 0);
    await sleep(2500);
    await say("b9-sent-now");
    console.log("before", JSON.stringify(before.filter((w) => /Queue|Also|Then|Last/.test(w))), "after", JSON.stringify((await words()).filter((w) => /Queue|Also|Then|Last/.test(w))));
    if (await has("composer-queue-panel")) await closeByList();
    await sleep(1000);
    await say("b10-end");
    // The last message: a second tap on Send now lands where Stop is.
    while (await has("composer-queue-pill")) {
      await openList();
      const [x, y] = middle(await box("a11y:Send queued message now", 0));
      shell(`input tap ${x} ${y}; input tap ${x} ${y}`);
      await sleep(2500);
      if (await has("composer-queue-panel")) await closeByList();
      await sleep(800);
    }
    await say("b11-sent-twice-tapped");
    console.log("agent", (await host.fetchAgent({ agentId: agents.List }))?.agent.status);
  });

  await ask("skin", { skin: "bright" });
  await go("Notes");
  await queue("Notes", note(1));
  await queue("Notes", note(2));
  await sleep(3000);
  await film("c-notes", async () => {
    await say("c1-notes-pill");
    await openList();
    await say("c2-notes-open");
    await closeByList();
    await tapMessageBox();
    await until("the keyboard is up", keyboardUp);
    await sleep(1200);
    await type("One of mine");
    await sendAndWatch("a message beside notes", 4000);
    await say("c3-beside-notes");
    // The row of pills moves sideways, and the chat list stays shut.
    const [x, y, w, h] = await box("composer-track-scroll");
    swipe(x + 60, y + h / 2, x + w - 20, y + h / 2, 250);
    await sleep(1200);
    await say("c4-row-swiped-right");
    await openList();
    await until("the keyboard is gone", () => !keyboardUp());
    await sleep(800);
    await say("c5-open-from-the-keyboard");
    await closeByList();
  });
} catch (error) {
  failed = true;
  console.log("FAILED", error.stack);
  picture(`${variant}-failed`);
}
await host.close();
process.exit(failed ? 1 : 0);
