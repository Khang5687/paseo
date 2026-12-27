// Lab only. control.mjs <variant...>: a Run card with thirty lines, in the sheet, by finger.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats, agents } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const picture = (name) => simctl("io", "booted", "screenshot", `${OUT}/${name}.png`);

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
const simctl = (...args) => execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
const hand = (...args) => {
  const all = [...args.map(String), "--platform", "ios", "--udid", process.env.DEVICE, "--session", "lab"];
  try {
    return execFileSync("agent-device", all, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 400_000 });
  } catch (error) {
    throw new Error(`agent-device ${args.join(" ")}: ${error.stdout ?? ""} ${error.stderr ?? ""}`.slice(0, 1200));
  }
};
async function launch() {
  for (let left = 3; ; left -= 1) {
    const hello = new Promise((resolve) => (onHello = resolve));
    hand("open", APP, "--relaunch", "--no-snapshot");
    if (await Promise.race([hello, sleep(90_000)])) break;
    if (left === 1) throw new Error("the app never said hello");
    console.log("no hello, once more");
  }
  await sleep(6000);
}
/** The phone's own question about notifications comes at any time and covers the app. */
function clearQuestion() {
  try {
    execFileSync(
      "agent-device",
      ["alert", "dismiss", "--platform", "ios", "--udid", process.env.DEVICE, "--session", "lab"],
      { encoding: "utf8", timeout: 60_000 },
    );
    console.log("closed the phone's question");
  } catch {
    // None there.
  }
}
/** Where a view with this ID is, in points: [x, y, width, height]. The last one is the front one. */
async function at(id, left = 20) {
  const pattern = id instanceof RegExp ? id.source : `^${id}$`;
  for (; left > 0; left -= 1) {
    const found = (await ask("boxes", { pattern })).filter((b) => b.box?.[3] > 0);
    if (found.length) return found.at(-1).box;
    await sleep(700);
  }
  throw new Error(`nothing called ${id}`);
}
async function tap(id) {
  const [x, y, w, h] = await at(id);
  hand("press", Math.round(x + w / 2), Math.round(y + h / 2));
  await sleep(1200);
}
const type = (words) => hand("type", words);
// FILMS of the send card, by finger.
const post = async (route, body) => {
  const res = await fetch(`http://127.0.0.1:47930${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${route}: ${text}`);
  return JSON.parse(text);
};
mkdirSync("/tmp/files", { recursive: true });
const file = (name, size, fill) => {
  writeFileSync(`/tmp/files/${name}`, typeof size === "number" ? Buffer.alloc(size, fill) : size);
  return `/tmp/files/${name}`;
};
const PDF = file("price-list-december.pdf", 284_000, 1);
const NOTES = file("packing-notes.md", "# Packing notes\n\nOne.\n");
const SHEET = file("a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx", 1_900_000, 2);
const LONG = Array.from({ length: 20 }, (_, i) => `${i + 1}. The crates left the dock this morning.`).join("\n");
const ids = [];
let manager = "Manager";
const askSend = async (messages, over = {}) => {
  const made = await post("/send", {
    v: 4,
    platform: "wa",
    ref: "15551234567@s.whatsapp.net",
    chat_id: "15551234567@s.whatsapp.net",
    chat_name: "Jordan Lee",
    profile: "personal",
    agent_id: agents[manager],
    at: null,
    job: null,
    messages: messages.map((m) => ({ images: [], files: [], later: [], ...m })),
    ...over,
  });
  ids.push(made.id);
  return made;
};
const PARTS =
  "^(send-card|send-card-(line|body|main|edited|done)|edit-view|edit-view-(input|chips|Done|Cancel)|message-input-root|code-run-(card|command))$";
let failed = false;
for (const variant of variants) {
  const say = async (name) => {
    picture(`${variant}-${name}`);
    const rows = await ask("boxes", { pattern: PARTS });
    console.log(variant, name, JSON.stringify(rows.map(({ id, box: b }) => [id, ...(b ?? [])])));
  };
  const film = async (name, act) => {
    const recorder = spawn("xcrun", ["simctl", "io", "booted", "recordVideo", "--codec", "h264", "--force", `${OUT}/${variant}-${name}.mp4`], { stdio: "ignore" });
    const over = new Promise((resolve) => recorder.on("exit", resolve));
    await sleep(2500);
    try {
      await act();
    } catch (error) {
      failed = true;
      console.log(variant, name, "FAILED", error.stack?.slice(0, 900));
      picture(`${variant}-${name}-failed`);
    }
    await sleep(1000);
    recorder.kill("SIGINT");
    await over;
  };
  /** Near its left side: the middle of a low card can hold "More". */
  const tapLeft = async (id) => {
    const [x, y, , h] = await at(id);
    hand("press", Math.round(x + 40), Math.round(y + Math.min(h / 2, 30)));
    await sleep(1500);
  };
  const show = async (messages, over) => {
    await askSend(messages, over);
    await at("send-card");
    await sleep(2000);
  };
  try {
    simctl("install", "booted", `/tmp/apps/${variant}.app`);
    simctl("ui", "booted", "appearance", "dark");
    await launch();
    await ask("addHost", { serverId, endpoint: "localhost:6812" });
    await sleep(6000);
    await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
    await ask("skin", { skin: "bright" });
    await ask("go", { serverId, workspaceId: chats.Manager });
    await sleep(4000);
    clearQuestion();
    await ask("press", { testID: "plugin-execution-approval-allow" }).catch((error) => console.log(String(error).slice(0, 200)));
    await sleep(3000);

    await show([{ text: LONG, files: [PDF, NOTES, SHEET] }]);
    await film("a-long-text", async () => {
      await say("a1-open");
      await tapLeft("send-card-edit");
      await say("a2-edit");
      type(" Typed.");
      await say("a3-typed");
      await tap("edit-view-Done");
      await say("a4-done");
      await tap("send-card-main");
      await sleep(3000);
      await say("a5-sent");
    });
    await show([{ text: "Hi Jordan, the new price list is here.", files: [PDF] }]);
    await film("b-message-box-first", async () => {
      const [x, y] = await at("message-input-root");
      hand("press", Math.round(x + 60), Math.round(y + 24));
      await sleep(1500);
      type("MyDraft");
      await say("b1-message-box");
      await tapLeft("send-card-edit");
      await say("b2-now-the-card");
      type(" Typed.");
      await tap("edit-view-Done");
      await say("b3-done");
      const [cx, cy, cw] = await at("send-card");
      hand("gesture", "pan", Math.round(cx + cw / 3), Math.round(cy + 24), 0, 110, 500);
      await sleep(1500);
      await say("b4-pulled-down");
    });
    await ask("go", { serverId, workspaceId: chats.Questions });
    await sleep(5000);
    await film("c-run-card", async () => {
      await tap("code-block-run");
      await tap("code-run-command");
      await sleep(1000);
      type(" -h");
      await say("c1-run-typed");
    });
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 1200));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
