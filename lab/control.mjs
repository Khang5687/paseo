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
const post = async (route, agentId, body = {}) => {
  const res = await fetch(`http://127.0.0.1:47930${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: 1, agent_id: agentId, ...body }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
};
const THEIRS = "Great module! Does it hide itself from other apps? My bank app checks for root, and it found something after I installed it. Also, where do I put the obb file? I copied it to Android/obb, but the game hangs on the loading screen every time I start it.";
const REPLY = "Thanks! The module adds files to /system, so other apps can see them. I'm working on hiding them on KernelSU.\n\nPut the .obb file next to the APK in Add game. In the normal Android/obb folder the app won't find it.";
const SHORTER = "Thanks! The module adds files to /system, so other apps can see them.\n\nPick the .obb file next to the APK in Add game. In the normal Android/obb folder the app won't find it.";
const me = agents.Manager;
const askPost = (over = {}) =>
  post("/ask", me, {
    site: "xda",
    to: "yaros1av",
    where: "Throwback32 thread",
    page: "https://xdaforums.com/t/throwback32.4812514/post-90620001",
    title: null,
    their_words: THEIRS,
    live_text: null,
    text: REPLY,
    files: [],
    not_before: null,
    ...over,
  });
const stateOf = async (id) => (await post("/list", me)).posts.find((p) => p.id === id)?.state;
const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");

let failed = false;
for (const variant of variants) {
  const say = async (name) => {
    picture(`${variant}-${name}`);
    const rows = await ask("boxes", { pattern: "^(send|post)-card(-.*)?$|^message-input-root$" });
    console.log(variant, name, JSON.stringify(rows.map(({ id, box: b }) => [id, ...(b ?? [])])));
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

    const down = async () => {
      if (keyboardUp()) shell("input keyevent 4");
      await sleep(2500);
    };
    const { id } = await askPost({ not_before: Date.now() / 1000 + 3 * 3600 });
    await box("post-card");
    await sleep(2500);
    await say("1-reply");
    await tap("message-input-root");
    await sleep(2000);
    console.log("keyboard up", keyboardUp());
    await say("2-chat-keyboard");
    await down();
    await tap("send-card-extra");
    await sleep(2500);
    shell("input text Shorter.%sLeave%sKernelSU%sout.");
    await sleep(1500);
    console.log("keyboard up", keyboardUp());
    await say("3-wish-keyboard");
    await tap("send-card-main");
    await sleep(3000);
    await down();
    console.log("after the wish:", await stateOf(id));
    await say("4-changing");
    await post("/revise", me, { id, text: SHORTER, title: null, files: null, not_before: null });
    await sleep(3000);
    await say("5-new-version");
    await tap("post-card-edit");
    await sleep(2500);
    shell("input text %sBye!");
    await sleep(1500);
    console.log("keyboard up", keyboardUp());
    await say("6-edit-keyboard");
    await tap("send-card-main");
    await sleep(1500);
    await down();
    await say("7-edited");
    await tap("send-card-main");
    await sleep(3000);
    console.log("after Post with a time:", await stateOf(id));
    await say("8-planned");
    await tap("post-card-cancel");
    await sleep(3000);
    console.log("after Cancel:", await stateOf(id));
    await say("9-cancelled");
    for (const done of (await ask("boxes", { pattern: "^post-card-X$" })).slice(0, 1)) if (done.box) await tap("post-card-X");

    // Two quick taps are one post, and what the agent gets is the text on the card, to the byte.
    const now = await askPost({ text: SHORTER });
    await box("post-card");
    await sleep(2500);
    const [mx, my, mw, mh] = await box("send-card-main");
    const at = `${Math.round((mx + mw / 2) * DP)} ${Math.round((my + mh / 2) * DP)}`;
    shell(`input tap ${at}; input tap ${at}`);
    await sleep(3000);
    console.log("after two quick taps:", await stateOf(now.id));
    await say("10-posting");
    const taken = await post("/take", me, { id: now.id });
    console.log("same bytes:", taken.text === SHORTER);
    await post("/done", me, { id: now.id, link: "https://xdaforums.com/t/throwback32.4812514/post-90620099", on_page: SHORTER, title_on_page: null });
    await sleep(2500);
    console.log("after done:", await stateOf(now.id));
    await say("11-posted");
    if ((await ask("boxes", { pattern: "^post-card-X$" })).length) await tap("post-card-X");

    // A new version comes and a tap lands in the same moment.
    const swap = await askPost({ text: "First words." });
    await box("post-card");
    await sleep(2500);
    const [sx, sy, sw, sh] = await box("send-card-main");
    await post("/revise", me, { id: swap.id, text: "Other words.", title: null, files: null, not_before: null });
    for (let i = 0; i < 4; i += 1) shell(`input tap ${Math.round((sx + sw / 2) * DP)} ${Math.round((sy + sh / 2) * DP)}`);
    await sleep(1500);
    console.log("a tap right after a new version:", await stateOf(swap.id));
    await post("/withdraw", me, { id: swap.id });
    await sleep(1500);

    const github = await askPost({ site: "github", to: "retro-ana", where: "throwback32 issue 12", page: "https://github.com/x/y/issues/12", their_words: "It crashes on my Pixel 9.", text: "Fixed in 0.4.1, thanks!" });
    await box("post-card");
    await sleep(2500);
    await say("12-copy-and-open");
    await tap("send-card-main");
    await sleep(4000);
    picture(`${variant}-13-page`);
    console.log("in front:", shell("dumpsys activity activities | grep -m1 topResumedActivity").trim());
    shell(`am start -n ${APP}/.MainActivity`);
    await sleep(4000);
    await say("14-did-you-post-it");
    await tap("message-input-root");
    await sleep(1500);
    shell("input keyevent 279");
    await sleep(1500);
    await say("15-pasted");
    await down();
    await tap("send-card-main");
    await sleep(2500);
    console.log("after I posted it:", await stateOf(github.id));
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 700));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
