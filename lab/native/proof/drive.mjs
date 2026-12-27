// Lab only. drive.mjs <out> <variant...>: real taps on the emulator, for two send bugs.
// The phone talks to the host through a relay here, which can swallow the host's answers or cut the line.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateSync } from "node:zlib";
import { WebSocket, WebSocketServer } from "ws";

const [out, ...variants] = process.argv.slice(2);
const APP = "sh.paseo.debug";
const results = [];
const say = (line) => {
  console.log(line);
  appendFileSync(`${out}/drive.log`, `${new Date().toISOString().slice(11, 19)} ${line}\n`);
};

// ---- relay ----
let mode = "open"; // open | deaf (the host's answers are dropped) | down
let deafOnCreate = false;
let createsSeen = 0;
const sockets = new Set();
const relay = http.createServer((_request, response) => response.writeHead(404).end());
const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 28 });
relay.on("upgrade", (request, socket, head) => {
  if (mode === "down") return socket.destroy();
  wss.handleUpgrade(request, socket, head, (phone) => {
    const protocols = (request.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const host = new WebSocket(`ws://127.0.0.1:6812${request.url}`, protocols, {
      maxPayload: 1 << 28,
    });
    const pair = { phone, host };
    sockets.add(pair);
    const waiting = [];
    host.on("open", () => waiting.splice(0).forEach(([data, binary]) => host.send(data, { binary })));
    phone.on("message", (data, binary) => {
      if (!binary) {
        const type = /"type":"([a-z_.]+\.request|[a-z_]+_request)"/.exec(String(data))?.[1];
        if (type) appendFileSync(`${out}/phone-requests.log`, `${type}\n`);
        if (type === "agent.create.request" || type === "create_agent_request") {
          createsSeen += 1;
          if (deafOnCreate) {
            deafOnCreate = false;
            mode = "deaf";
          }
        }
      }
      if (host.readyState === WebSocket.OPEN) host.send(data, { binary });
      else waiting.push([data, binary]);
    });
    host.on("message", (data, binary) => {
      if (mode === "open" && phone.readyState === WebSocket.OPEN) phone.send(data, { binary });
    });
    const end = () => {
      sockets.delete(pair);
      phone.terminate();
      host.terminate();
    };
    for (const side of [phone, host]) {
      side.on("close", end);
      side.on("error", end);
    }
  });
});
relay.listen(6813, "127.0.0.1");
function line(next) {
  mode = next;
  if (next !== "down") return;
  for (const { phone, host } of sockets) {
    phone.terminate();
    host.terminate();
  }
}

// ---- phone ----
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);
const shot = (name) =>
  writeFileSync(
    `${out}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );
const unescape = (value) =>
  value
    .replace(/&#10;/g, "\n")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
let lastXml = "";
async function screen() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      shell("rm -f /sdcard/ui.xml; uiautomator dump /sdcard/ui.xml");
      lastXml = adb("exec-out", "cat", "/sdcard/ui.xml");
      if (lastXml.includes("<node"))
        return [...lastXml.matchAll(/<node [^>]*>/g)].map(([tag]) => {
          const node = {};
          for (const [, key, value] of tag.matchAll(/([\w-]+)="([^"]*)"/g))
            node[key] = unescape(value);
          return node;
        });
    } catch {
      // The screen was still moving.
    }
    await sleep(700);
  }
  return [];
}
const id = (value) => (node) => node["resource-id"] === value;
const idStarts = (value) => (node) => node["resource-id"]?.startsWith(value);
const desc = (pattern) => (node) => pattern.test(node["content-desc"] ?? "");
const isBox = (node) => node.class === "android.widget.EditText";
const SEND = desc(/^(Send message|Queue message|Create)$/);
const find = async (match) => (await screen()).find(match);
async function waitFor(what, match, ms = 60_000) {
  const until = Date.now() + ms;
  for (;;) {
    const node = await find(match);
    if (node) return node;
    if (Date.now() > until) throw new Error(`did not see ${what}`);
    await sleep(800);
  }
}
function tapNode(node) {
  const [x1, y1, x2, y2] = node.bounds.match(/\d+/g).map(Number);
  shell(`input tap ${Math.round((x1 + x2) / 2)} ${Math.round((y1 + y2) / 2)}`);
}
async function tap(what, match, ms) {
  tapNode(await waitFor(what, match, ms));
  await sleep(1200);
}
async function typeWords(words) {
  await tap("the message box", isBox);
  shell(`input text '${words.replace(/ /g, "%s")}'`);
  await sleep(1500);
}
/** What the box holds; an empty box reports its grey hint, or nothing. */
const boxText = async () => (await waitFor("the message box", isBox)).text ?? "";
async function openApp() {
  shell(`am start -n ${APP}/.MainActivity`);
  await sleep(6000);
}
const killApp = () => shell(`am force-stop ${APP}`);
const inApp = id("menu-button");
const onNewWorkspace = id("new-workspace-header");
/** Adds the host the way a person does, unless the build already found it on localhost. */
async function connectHost(variant) {
  const manual = (node) => node.text === "Connect manually";
  const first = await waitFor("the app", (node) => inApp(node) || manual(node));
  if (inApp(first)) return;
  tapNode(first);
  await sleep(1500);
  const direct = await find(id("add-host-method-direct"));
  if (direct) {
    tapNode(direct);
    await sleep(1500);
  }
  await tap("the host field", id("direct-host-input"));
  shell("input text localhost");
  await sleep(800);
  await tap("the port field", id("direct-port-input"));
  shell("input text 6812");
  await sleep(800);
  shot(`${variant}-0-connect`);
  shell("input keyevent 66");
  await sleep(6000);
  if (await find(id("direct-host-input"))) await tap("Connect", id("direct-host-submit"));
  await waitFor("the app with a host", inApp);
  shot(`${variant}-0-connected`);
}
/** Opens a workspace from the sidebar, whatever is on screen. */
async function openWorkspace(workspaceId) {
  const row = idStarts("sidebar-workspace-row-");
  const visible = (node) => Number(node.bounds?.match(/-?\d+/)?.[0]) >= 0;
  const mine = (node) =>
    row(node) && node["resource-id"].endsWith(`:${workspaceId}`) && visible(node);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const found = await find(mine);
    if (found) {
      tapNode(found);
      await sleep(3000);
      return;
    }
    const menu = await find(
      (node) => node["resource-id"] === "menu-button" || node["content-desc"] === "Open menu",
    );
    if (menu) tapNode(menu);
    await sleep(2500);
  }
  throw new Error("the workspace is not in the sidebar");
}
/** Leaves the chat on screen as it is, or opens it when the app came up somewhere else. */
async function ensureBox(workspaceId) {
  const nodes = await screen();
  if (!nodes.some(isBox) || nodes.some(onNewWorkspace)) await openWorkspace(workspaceId);
}

// ---- a picture for the photo picker ----
function png(size, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = ~0;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(~crc >>> 0);
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, ...Array.from({ length: size }, () => rgb).flat()]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
async function addPhoto(tag) {
  await tap("the attach button", id("message-input-attach-button"));
  await tap("Add image", id("message-input-attachment-menu-item-image"));
  await sleep(3000);
  shot(`${tag}-picker`);
  await tap(
    "a photo in Android's picker",
    (node) =>
      /^(Photo|Media) taken/i.test(node["content-desc"] ?? "") ||
      /icon_thumbnail/.test(node["resource-id"] ?? ""),
    30_000,
  );
  const add = await find(
    (node) => /^(Add|Done)\b/i.test(node.text ?? "") || /button_add/.test(node["resource-id"] ?? ""),
  );
  if (add) tapNode(add);
  await sleep(4000);
}

// ---- host ----
const { DaemonClient } = await import(
  new URL("../../client/dist/daemon-client.js", import.meta.url).href
);
async function hostClient() {
  for (let left = 90; ; left -= 1) {
    const client = new DaemonClient({
      url: "ws://127.0.0.1:6812/ws",
      clientId: `proof-${Date.now()}-${left}`,
      clientType: "cli",
      appVersion: "0.99.0",
      reconnect: { enabled: false },
    });
    try {
      await client.connect();
      return client;
    } catch (error) {
      if (!left) throw error;
      await sleep(1000);
    }
  }
}
const host = await hostClient();
function project(name) {
  const dir = `/tmp/proof-projects/${name}`;
  mkdirSync(dir, { recursive: true });
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  writeFileSync(`${dir}/README.md`, `# ${name}\n`);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  return dir;
}
async function workspace(name) {
  const dir = project(name);
  const made = await host.createWorkspace({ source: { kind: "directory", path: dir }, title: name });
  if (made.error || !made.workspace) throw new Error(JSON.stringify(made).slice(0, 400));
  return { id: made.workspace.id, dir };
}
async function chatsIn(workspaceId) {
  const page = await host.fetchAgents({ page: { limit: 200 } });
  return page.entries.map((entry) => entry.agent).filter((agent) => agent.workspaceId === workspaceId);
}
async function userMessages(agentId) {
  const timeline = await host.fetchAgentTimeline(agentId, { limit: 100 });
  return timeline.entries.map((entry) => entry.item).filter((item) => item.type === "user_message");
}
function uploadedFiles(dir = "/tmp/proof-home/uploads") {
  try {
    return readdirSync(dir).flatMap((name) => {
      const path = `${dir}/${name}`;
      return statSync(path).isDirectory() ? uploadedFiles(path) : [path];
    });
  } catch {
    return [];
  }
}

/** Walks the phone's sheets to a test model: settings, then Model, then the list or its search. */
async function pickModel(tag) {
  await tap("the model picker", id("combined-model-selector"));
  let searched = false;
  for (let step = 0; step < 8; step += 1) {
    const nodes = await screen();
    const wanted = nodes.find((node) => node.text === "Ten second stream");
    if (wanted) {
      tapNode(wanted);
      await sleep(2000);
      const close = await find(desc(/^Close$/));
      if (close) tapNode(close);
      await sleep(1500);
      return;
    }
    const search = nodes.find(id("model-search-all-input"));
    const next =
      nodes.find((node) => node.text === "Model") ??
      nodes.find((node) => /^Mock/.test(node.text ?? ""));
    if (search && !searched) {
      searched = true;
      tapNode(search);
      await sleep(800);
      shell("input text Ten");
    } else if (next) {
      tapNode(next);
    }
    await sleep(1500);
    shot(`${tag}-model-${step}`);
  }
  throw new Error("the test model is not in the picker");
}

// ---- the two bugs ----
async function newChatWithPhoto(variant) {
  const tag = `${variant}-newchat`;
  const place = await workspace(`newchat-${variant}`);
  const words = `photo first message ${variant}`;
  const uploadsBefore = uploadedFiles().length;
  await openWorkspace(place.id);
  const launcher = await find(id("workspace-new-tab-agent"));
  if (launcher) {
    tapNode(launcher);
    await sleep(2500);
  }
  await typeWords(words);
  // A first chat has no model picked yet.
  await pickModel(tag);
  await addPhoto(tag);
  shot(`${tag}-1-before-send`);
  const before = createsSeen;
  deafOnCreate = true;
  await tap("Send", SEND);
  for (let wait = 0; createsSeen === before; wait += 1) {
    if (wait > 60) throw new Error("the app never asked for the chat");
    await sleep(500);
  }
  await sleep(4000);
  shot(`${tag}-2-on-its-way`);
  killApp();
  const madeFirst = (await chatsIn(place.id)).length;
  line("open");
  await openApp();
  await ensureBox(place.id);
  await sleep(4000);
  shot(`${tag}-3-opened-again`);
  const restored = await boxText();
  await tap("Send", SEND);
  await sleep(20_000);
  shot(`${tag}-4-sent-again`);
  const chats = await chatsIn(place.id);
  const sent = [];
  for (const chat of chats) sent.push(...(await userMessages(chat.id)));
  writeFileSync(
    `${out}/${tag}-host.json`,
    JSON.stringify({ chats: chats.map((chat) => chat.id), sent }, null, 1),
  );
  const uploads = uploadedFiles().length - uploadsBefore;
  return `chats on the host before the second send: ${madeFirst}; after: ${chats.length}; photo uploads: ${uploads}; user messages: ${sent.length}; box after reopening: "${restored}"`;
}

async function offlineSend(variant) {
  const tag = `${variant}-offline`;
  const place = await workspace(`offline-${variant}`);
  const chat = await host.createAgent({
    config: { provider: "mock", model: "e2e-fast-stream", modeId: "load-test", cwd: place.dir },
    workspaceId: place.id,
    initialPrompt: "Start.",
  });
  await host.waitForFinish(chat.id, 60_000);
  const words = `offline words ${variant}`;
  await openWorkspace(place.id);
  await typeWords(words);
  // Time for the draft to reach the host.
  await sleep(8000);
  shot(`${tag}-1-typed`);
  line("down");
  await sleep(6000);
  await tap("Send", SEND);
  await sleep(4000);
  shot(`${tag}-2-sent-offline`);
  const afterSend = await boxText();
  say(`${tag}: waiting 6 minutes, past the 5 the clean-up gives an emptied box`);
  await sleep(6 * 60_000);
  killApp();
  await openApp();
  await ensureBox(place.id);
  shot(`${tag}-3-opened-offline`);
  line("open");
  await sleep(30_000);
  await ensureBox(place.id);
  shot(`${tag}-4-online`);
  const box = await boxText();
  // Once more: a second opening shows what is kept.
  killApp();
  await openApp();
  await ensureBox(place.id);
  await sleep(10_000);
  shot(`${tag}-5-opened-again`);
  const later = await boxText();
  const arrived = (await userMessages(chat.id)).filter((item) => item.text.includes(words)).length;
  return `box right after the offline send: "${afterSend}"; online: "${box}"; opened again: "${later}"; times the message reached the host: ${arrived}`;
}

// ---- run ----
writeFileSync("/tmp/proof.png", png(256, [220, 40, 40]));
adb("push", "/tmp/proof.png", "/sdcard/Pictures/proof.png");
shell("am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file:///sdcard/Pictures/proof.png");
let failed = false;
for (const variant of variants) {
  line("open");
  adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
  shell(`pm clear ${APP}`);
  shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS || true`);
  adb("reverse", "tcp:6812", "tcp:6813");
  await openApp();
  await sleep(10_000);
  shot(`${variant}-0-home`);
  try {
    await connectHost(variant);
  } catch (error) {
    failed = true;
    shot(`${variant}-connect-FAILED`);
    await screen();
    writeFileSync(`${out}/${variant}-connect-FAILED.xml`, lastXml);
    say(`${variant} | connect | FAILED: ${error.message}`);
    results.push(`| ${variant} | connect | FAILED: ${error.message} |`);
    continue;
  }
  for (const [name, scenario] of [
    ["new chat with a photo, app killed", newChatWithPhoto],
    ["sent offline, then online", offlineSend],
  ].filter(([name]) => name.includes(process.env.ONLY ?? ""))) {
    try {
      const result = await scenario(variant);
      say(`${variant} | ${name} | ${result}`);
      results.push(`| ${variant} | ${name} | ${result} |`);
    } catch (error) {
      failed = true;
      const slug = `${variant}-${scenario.name}-FAILED`;
      shot(slug);
      await screen();
      writeFileSync(`${out}/${slug}.xml`, lastXml);
      say(`${variant} | ${name} | FAILED: ${error.message}`);
      results.push(`| ${variant} | ${name} | FAILED: ${error.message} |`);
    }
    line("open");
    deafOnCreate = false;
  }
}
writeFileSync(`${out}/results.md`, ["| app | case | what happened |", "|---|---|---|", ...results, ""].join("\n"));
await host.close();
process.exit(failed ? 1 : 0);
