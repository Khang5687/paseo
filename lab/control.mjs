// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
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

const DP = 3;
const box = async (testID, nth = 0) => {
  for (let left = 30; left > 0; left -= 1) {
    const found = (await ask("boxes", { pattern: `^${testID}$` })).filter((b) => b.box?.[3] > 0);
    if (found[nth]) return found[nth].box;
    await sleep(1000);
  }
  throw new Error(`nothing called ${testID}`);
};
/** A finger, not a call into the app. */
async function tap(testID, nth) {
  const [x, y, w, h] = await box(testID, nth);
  // In the message box the words are at the top and the buttons below them.
  const down = testID === "message-input-root" ? 24 : h / 2;
  shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + down) * DP)}`);
  await sleep(1500);
}
const post = async (route, body) => {
  const res = await fetch(`http://127.0.0.1:47930${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: "messages" in body ? 3 : 2, ...body }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
};
const TEXTS = [
  "Test 1 of 2 from Paseo.",
  "Test 2 of 2: both came with one Send.",
  "The crates left the dock this morning and should be with you before Friday.",
  "Two are fragile.",
  "Please open those first.",
  "The packing list comes tonight.",
  "Call me when the truck is there.",
  "See you Friday!",
  "The last crate is the heavy one, so bring the trolley.",
  "Thanks!",
];
const askSet = (count, agentId = agents.Manager) =>
  post("/send", {
    kind: "send",
    platform: "wa",
    ref: "15551234567@s.whatsapp.net",
    chat_id: "15551234567@s.whatsapp.net",
    chat_name: "self",
    profile: "personal",
    agent_id: agentId,
    qid: null,
    planned_at: null,
    messages: TEXTS.slice(0, count).map((text) => ({ text, images: [], files: [] })),
  });
const sent = () => {
  try {
    return readFileSync("/tmp/fake-chat/sent.jsonl", "utf8").trim().split("\n").map((line) => JSON.parse(line).text);
  } catch {
    return [];
  }
};
const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");

let failed = false;
for (const variant of variants) {
  const say = async (name) => {
    picture(`${variant}-${name}`);
    const rows = await ask("boxes", { pattern: "^send-card(-body|-more|-main|-details|-quiet|-edit|-input|-problem|-fade-.*)?$|^message-input-root$|^composer-queue-(pause-toggle|clear)$" });
    console.log(variant, name, JSON.stringify(rows.map(({ id, box: b }) => [id.replace("send-card", "card"), ...(b ?? [])])));
  };
  try {
    shell(`pm uninstall ${APP} || true`);
    adb("install", "-g", `/tmp/apk/${variant}.apk`);
    shell("wm size 1080x2376");
    shell("wm density 480");
    shell("cmd uimode night yes");
    shell("settings put secure show_ime_with_hard_keyboard 1");
    await launch();
    await ask("addHost", { serverId, endpoint: "localhost:6812" });
    await sleep(6000);
    await ask("go", { serverId, workspaceId: chats.Manager });
    await sleep(4000);
    await press("plugin-execution-approval-allow").catch((error) => console.log(String(error).slice(0, 200)));
    await sleep(3000);

    const two = await askSet(2);
    await box("send-card");
    await sleep(2500);
    await say("two");
    await post("/withdraw", { profile: "personal", id: two.id });
    await sleep(1500);

    const many = await askSet(10);
    await box("send-card");
    await sleep(2500);
    await say("ten");
    // The keyboard once up and down again: the card must get its room back.
    await tap("message-input-root");
    await sleep(2000);
    console.log("keyboard up", keyboardUp());
    await say("ten-keyboard");
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(2500);
    console.log("keyboard up", keyboardUp());
    await say("ten-after-keyboard");

    const [x, y, w, h] = await box("send-card-body");
    const mid = Math.round((x + w / 2) * DP);
    shell(`input swipe ${mid} ${Math.round((y + h - 80) * DP)} ${mid} ${Math.round((y + 40) * DP)} 900`);
    await sleep(2000);
    await say("ten-scrolled");
    await post("/withdraw", { profile: "personal", id: many.id });
    await sleep(1500);

    await askSet(3);
    await box("send-card");
    await sleep(2500);
    await say("three");
    await tap("send-card-edit", 0);
    await sleep(2500);
    shell("input text %sAnd%sthe%skeyboard");
    await sleep(1500);
    await say("edit");
    await tap("send-card-main");
    await sleep(1500);
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(2000);
    await say("edited");
    const before = sent().length;
    await tap("send-card-main");
    await sleep(4000);
    picture(`${variant}-sent`);
    console.log(variant, "went out", JSON.stringify(sent().slice(before)));
    // What went out stays ten minutes; the next build starts without it.
    const [dx, dy, dw, dh] = await box("send-card-done");
    shell(`input tap ${Math.round((dx + dw - 22) * DP)} ${Math.round((dy + dh / 2) * DP)}`);
    await sleep(1000);

    // A chat with one queued message, and the keyboard open: the least room a card ever gets.
    await ask("go", { serverId, workspaceId: chats.Busy });
    await sleep(4000);
    await askSet(2, agents.Busy);
    await box("send-card");
    await sleep(2000);
    await tap("send-card-quiet");
    await sleep(3000);
    await askSet(3, agents.Busy);
    await box("send-card");
    await sleep(2500);
    await say("queued");
    await tap("send-card-edit", 0);
    await sleep(2500);
    shell("input text %snow");
    await sleep(1500);
    console.log("keyboard up", keyboardUp());
    await say("queued-edit-keyboard");
    await tap("send-card-main");
    await sleep(1500);
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(2000);
    await tap("message-input-root");
    await sleep(2000);
    console.log("keyboard up", keyboardUp());
    await say("queued-keyboard");

    // A tall message box, over the open keyboard and after it.
    const [gx, gy, gw, gh] = await box("composer-resize-grip");
    const grip = Math.round((gx + gw / 2) * DP);
    shell(`input swipe ${grip} ${Math.round((gy + gh / 2) * DP)} ${grip} 200 800`);
    await sleep(2000);
    await say("tall-keyboard");
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(3000);
    console.log("keyboard up", keyboardUp());
    await say("tall-after-keyboard");
    const [ax, ay, aw, ah] = await box("composer-resize-grip");
    const grown = Math.round((ax + aw / 2) * DP);
    shell(`input swipe ${grown} ${Math.round((ay + ah / 2) * DP)} ${grown} 2200 800`);
    await sleep(2500);
    await say("tall-put-back");
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 700));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
