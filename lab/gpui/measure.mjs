// Lab: runs the Electron app and the GPUI app in turns against one daemon and writes what they cost.
//   node lab/gpui/measure.mjs calibrate|pictures|measure <seed.json> <out dir> [rounds]
// The measured apps carry no test hooks: the mouse and the screen recording come from screen.swift.
// Only `calibrate` and `pictures` start them with CDP or the test driver, to learn where things are.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { connect } from "./daemon.mjs";
import { extras } from "./extras.mjs";

const [, , phase, seedFile, outArg, roundsArg] = process.argv;
const out = path.resolve(outArg);
mkdirSync(out, { recursive: true });
const seed = JSON.parse(readFileSync(seedFile, "utf8"));
const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "packages/desktop/package.json"));
const log = (text) => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${text}\n`);

const APPS = {
  electron: { app: process.env.ELECTRON_APP, name: "Paseo" },
  gpui: { app: process.env.GPUI_APP, name: "Paseo GPUI" },
};
const DRIVER_APP = process.env.GPUI_DRIVER_APP;
const DRIVER_LIB = process.env.GPUI_DRIVER_LIB;

// ---- screen tool -----------------------------------------------------------------------------
const screen = spawn(process.env.SCREEN, [], { stdio: ["pipe", "pipe", "inherit"], cwd: out });
const waiting = [];
createInterface({ input: screen.stdout }).on("line", (line) => waiting.shift()(JSON.parse(line)));
const tell = (...words) =>
  new Promise((resolve, reject) => {
    const late = setTimeout(
      () => reject(new Error(`the screen tool gave no answer to: ${words.slice(0, 5).join(" ")}`)),
      180_000,
    );
    waiting.push((answer) => {
      clearTimeout(late);
      resolve(answer);
    });
    screen.stdin.write(`${words.join("\t")}\n`);
  });

// ---- processes -------------------------------------------------------------------------------
function processes(appPath) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,time=,rss=,command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, time, rss, command]) => ({
      pid: +pid,
      ppid: +ppid,
      seconds: time.split(/[:-]/).reduce((sum, part) => sum * 60 + Number(part), 0),
      rssMB: rss / 1024,
      command,
    }));
  const own = new Set(rows.filter((r) => r.command.startsWith(`${appPath}/`)).map((r) => r.pid));
  for (let grown = true; grown; ) {
    grown = false;
    for (const row of rows) {
      if (!own.has(row.pid) && own.has(row.ppid)) {
        own.add(row.pid);
        grown = true;
      }
    }
  }
  const server = rows.find((r) => r.command.includes("WindowServer"));
  return { own: rows.filter((r) => own.has(r.pid)), windowServer: server?.seconds ?? 0 };
}
const mainPid = (appPath) =>
  processes(appPath).own.find((r) => r.command.startsWith(`${appPath}/Contents/MacOS/`))?.pid;

function memory(appPath) {
  const { own } = processes(appPath);
  // `footprint` is what Activity Monitor calls Memory; it counts shared pages once.
  const text = execFileSync(
    "sudo",
    ["footprint", "-f", "bytes", ...own.flatMap((r) => ["-p", String(r.pid)])],
    {
      encoding: "utf8",
      maxBuffer: 1 << 26,
    },
  );
  const each = [...text.matchAll(/^(.*?) \[(\d+)\][^\n]*Footprint: (\d+) B/gm)].map((m) => ({
    name: m[1],
    MB: +(m[3] / 1048576).toFixed(1),
  }));
  return {
    footprintMB: +each.reduce((sum, r) => sum + r.MB, 0).toFixed(1),
    rssMB: +own.reduce((sum, r) => sum + r.rssMB, 0).toFixed(1),
    processes: own.length,
    each,
  };
}

/** Processor seconds per minute over `ms`, of the app and of the window server. */
async function processor(appPath, ms) {
  const before = processes(appPath);
  const start = performance.now();
  await sleep(ms);
  const after = processes(appPath);
  const minutes = (performance.now() - start) / 60_000;
  const old = new Map(before.own.map((r) => [r.pid, r.seconds]));
  const used = after.own.reduce((sum, r) => sum + r.seconds - (old.get(r.pid) ?? 0), 0);
  return {
    appSecPerMin: +(used / minutes).toFixed(2),
    windowServerSecPerMin: +((after.windowServer - before.windowServer) / minutes).toFixed(2),
  };
}

async function quit(appPath) {
  const pid = mainPid(appPath);
  if (!pid) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
  for (let i = 0; i < 40 && processes(appPath).own.length > 0; i++) await sleep(250);
  for (const row of processes(appPath).own) {
    log(`still there, killed: ${row.command.slice(0, 120)}`);
    try {
      process.kill(row.pid, "SIGKILL");
    } catch {}
  }
  await sleep(1500);
}

/** Both apps at one place and size, tall enough for every chat row the mouse needs. */
async function sameWindow(pid, bounds) {
  try {
    execFileSync(
      "osascript",
      [
        "-e",
        `tell application "System Events" to tell (first process whose unix id is ${pid})
        set position of window 1 to {300, 40}
        set size of window 1 to {1280, 1000}
      end tell`,
      ],
      { timeout: 20_000 },
    );
    await sleep(700);
    const now = await tell("window", pid);
    return now.none ? bounds : now;
  } catch (error) {
    log(`window not moved: ${error.message.slice(0, 200)}`);
    return bounds;
  }
}

async function windowOf(appPath) {
  for (let i = 0; i < 80; i++) {
    const pid = mainPid(appPath);
    const bounds = pid && (await tell("window", pid));
    if (bounds && !bounds.none && bounds.w > 300) return sameWindow(pid, bounds);
    await sleep(250);
  }
  throw new Error(`no window for ${appPath}`);
}

// ---- instrumented apps -----------------------------------------------------------------------
async function openElectron() {
  const { chromium } = require("playwright");
  const { app } = APPS.electron;
  await tell(
    "act",
    "open",
    "-n",
    "-a",
    app,
    "--env",
    "PASEO_ELECTRON_FLAGS=--remote-debugging-address=127.0.0.1 --remote-debugging-port=9333",
  );
  let browser;
  for (let i = 0; !browser; i++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9333");
    } catch (error) {
      if (i > 60) throw error;
      await sleep(500);
    }
  }
  let page;
  for (let i = 0; !page && i < 60; i++) {
    page = browser
      .contexts()[0]
      ?.pages()
      .find((p) => /paseo|app/.test(p.url()) && !p.url().startsWith("devtools"));
    if (!page) await sleep(500);
  }
  return {
    path: app,
    rects: (prefix) =>
      page.evaluate((start) => {
        const list = [];
        for (const el of document.querySelectorAll(
          start ? `[data-testid^="${start}"]` : "[data-testid]",
        )) {
          const r = el.getBoundingClientRect();
          if (r.width && r.height) {
            list.push({
              id: el.dataset.testid,
              x: r.x,
              y: r.y,
              w: r.width,
              h: r.height,
              text: el.innerText?.slice(0, 80),
            });
          }
        }
        return list;
      }, prefix),
    click: async (rect) => page.mouse.click(rect.x + rect.w / 2, rect.y + rect.h / 2),
    press: (key) =>
      page.keyboard.press(
        key.startsWith("cmd-") ? `Meta+${key.slice(4)}` : key[0].toUpperCase() + key.slice(1),
      ),
    shot: (file) => page.screenshot({ path: file }),
    // Inside the app: a reload opens the last chat again.
    go: (to) =>
      page.evaluate((next) => {
        history.pushState(null, "", next);
        window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
        return location.pathname;
      }, to),
    tapId: (id, start) =>
      page
        .locator(start ? `[data-testid^="${id}"]` : `[data-testid="${id}"]`)
        .filter({ visible: true })
        .first()
        .click({ timeout: 4000 }),
    tapText: (text) =>
      page
        .getByText(text, { exact: true })
        .filter({ visible: true })
        .last()
        .click({ timeout: 4000 }),
    type: async (text, here) => {
      if (!here)
        await page
          .locator('[data-testid="message-input-root"] textarea')
          .first()
          .click({ timeout: 4000 });
      await page.keyboard.type(text);
    },
    scroll: async (id, up) => {
      const box = await page
        .locator(`[data-testid="${id}"]`)
        .filter({ visible: true })
        .first()
        .boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -up);
    },
    texts: () => page.evaluate(() => document.body.innerText.slice(0, 6000)),
    close: async () => {
      await browser.close().catch(() => {});
      await quit(app);
    },
  };
}

async function openGpui() {
  const { GpuiDriverClient } = await import(
    pathToFileURL(path.join(DRIVER_LIB, "dist/client.js")).href
  );
  // Our app always has something moving on its first screens, so it never counts as idle.
  GpuiDriverClient.prototype.waitForIdle = async () => ({ idle: true });
  const client = await GpuiDriverClient.launch({
    executable: path.join(DRIVER_APP, "Contents/MacOS", readExecutable(DRIVER_APP)),
    headed: true,
    timeout: 60_000,
    logFile: path.join(out, "gpui-driver.log"),
  }).catch(async (error) => {
    log(`driver launch: ${error.message}`);
    throw error;
  });
  const flat = (node) => [node, ...(node.children ?? []).flatMap(flat)];
  const nodes = async () => (await client.request("tree", {}, 30_000)).children.flatMap(flat);
  return {
    path: DRIVER_APP,
    client,
    rects: async (prefix) =>
      // The tree's frames count from the parent; a query's count from the window.
      (await client.query("testID", prefix, { exact: false }))
        .filter((n) => n.testID?.startsWith(prefix) && n.frame.width && n.frame.height)
        .map((n) => ({
          id: n.testID,
          tag: n.tag,
          x: n.frame.x,
          y: n.frame.y,
          w: n.frame.width,
          h: n.frame.height,
          hidden: !n.visible,
          text: n.text.slice(0, 80),
        })),
    click: async (rect) => {
      const point = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      await client.request("mouseMove", point);
      await client.request("mouseDown", point);
      await client.request("mouseUp", point);
    },
    press: (key) => client.press(key.replace("cmd-", "secondary-").toLowerCase()),
    shot: async (file) => writeFileSync(file, await client.screenshot()),
    go: (to) => client.request("openUrl", { url: `paseo://${to}` }).then(() => true),
    tapId: async (id, start) => {
      const hit = (await client.query("testID", id, { exact: !start })).find((m) => m.visible);
      if (!hit) throw new Error(`not there: ${id}`);
      await client.click(hit.tag);
    },
    tapText: async (text) => {
      const hits = await client.query("text", text, { exact: true });
      const hit = hits.findLast((m) => m.visible);
      if (!hit) throw new Error(`not there: ${text}`);
      await client.click(hit.tag);
    },
    type: async (text, here) => {
      let tag = here ? (await client.focusReadout()).focusedTag : null;
      if (!tag) {
        const box = (await nodes()).find((n) => n.testID === "message-input-root" && n.frame[2]);
        tag = box && flat(box).find((n) => n.component === "TextInput")?.tag;
      }
      if (!tag) throw new Error("no text box");
      if (!here) await client.click(tag);
      await client.typeText(tag, text);
    },
    scroll: async (id, up) => {
      const hit = (await client.query("testID", id, { exact: true })).find((m) => m.visible);
      if (!hit) throw new Error(`not there: ${id}`);
      await client.request("scroll", { tag: hit.tag, dx: 0, dy: up });
    },
    logs: () => client.request("logs", {}),
    texts: async () =>
      (await nodes())
        .map((n) => n.text)
        .filter(Boolean)
        .join("\n")
        .slice(0, 6000),
    close: async () => {
      await client.close().catch(() => {});
      await quit(DRIVER_APP);
    },
  };
}
const readExecutable = (app) =>
  execFileSync(
    "plutil",
    ["-extract", "CFBundleExecutable", "raw", path.join(app, "Contents/Info.plist")],
    {
      encoding: "utf8",
    },
  ).trim();
const OPEN = { electron: openElectron, gpui: openGpui };

const rowId = (key) => `sidebar-workspace-row-${seed.serverId}:${seed.chats[key].workspaceId}`;
async function rectOf(app, id, tries = 60) {
  for (let i = 0; i < tries; i++) {
    const found = (await app.rects(id)).find((r) => r.id === id) ?? (await app.rects(id))[0];
    if (found) return found;
    await sleep(500);
  }
  return null;
}

// ---- phases ----------------------------------------------------------------------------------
async function calibrate() {
  const places = {};
  for (const name of ["electron", "gpui"]) {
    try {
      log(`calibrate ${name}`);
      const app = await OPEN[name]();
      await windowOf(app.path);
      await sleep(12_000);
      await app
        .shot(path.join(out, `cal-${name}-start.png`))
        .catch((e) => log(`shot: ${e.message}`));
      await tell("shot", `cal-${name}-desk.png`);
      if (process.env.PICTURES === "1") {
        // The question about the lab plugin covers the app until it is answered.
        await app.tapText("Allow").catch((e) => log(`allow: ${e.message.slice(0, 80)}`));
        await sleep(2000);
      }
      // An app opens where it was left; the list is at its top on a new start here.
      await app.go("/new").catch((e) => log(`new: ${e.message.slice(0, 80)}`));
      await sleep(3000);
      let first = await rectOf(app, rowId("longA"), 6);
      if (!first || first.hidden) {
        // The GPUI app starts with the chat list closed, like a phone.
        await app.tapId("menu-button").catch((e) => log(`list: ${e.message.slice(0, 80)}`));
        await sleep(2000);
        first = await rectOf(app, rowId("longA"), 20);
      }
      writeFileSync(path.join(out, `cal-${name}.txt`), await app.texts());
      if (!first) throw new Error("no chat rows; see the pictures");
      await app.click(first);
      await sleep(5000);
      if (!(await rectOf(app, "agent-chat-scroll", 4))) {
        log(`${name}: the first click opened no chat, once more`);
        await app.tapId(rowId("longA"));
        await sleep(5000);
      }
      places[name] = {};
      for (const key of Object.keys(seed.chats))
        places[name][key] = await rectOf(app, rowId(key), 2);
      places[name].chat = await rectOf(app, "agent-chat-scroll", 4);
      places[name].composer = await rectOf(app, "message-input-root", 4);
      await app
        .shot(path.join(out, `cal-${name}-chat.png`))
        .catch((e) => log(`shot: ${e.message}`));
      await tell("shot", `cal-${name}-chat-desk.png`);
      places[name].window = await windowOf(app.path);
      await sleep(2000);
      await app.close();
    } catch (error) {
      log(`calibrate ${name} failed: ${error.stack}`);
      for (const appPath of [APPS.electron.app, DRIVER_APP]) await quit(appPath);
    }
  }
  writeFileSync(path.join(out, "places.json"), JSON.stringify(places, null, 2));
  log(JSON.stringify(places));
  // The app that does not start makes every later step worthless.
  if (existsSync(APPS.gpui.app) && !places.gpui) process.exit(1);
}

async function measure() {
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  const client = await connect();
  const results = [];
  const rounds = Number(roundsArg ?? 5);
  const save = () => writeFileSync(path.join(out, "results.json"), JSON.stringify(results));
  const writing = async (keys) => {
    for (const key of keys)
      await client.sendAgentMessage(seed.chats[key].agentId, "Write for a long time");
  };
  const stopWriting = async (keys) => {
    for (const key of keys) await client.cancelAgent(seed.chats[key].agentId).catch(() => {});
    await sleep(4000);
  };
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? ["gpui", "electron"] : ["electron", "gpui"];
    for (const name of order) {
      const { app } = APPS[name];
      const at = places[name];
      const row = { round, app: name, open: [], scroll: [] };
      results.push(row);
      const pic = (label) => (round < 2 ? `${name}-${round}-${label}` : "-");
      try {
        await quit(APPS.electron.app);
        await quit(APPS.gpui.app);
        await tell("act", "move", 5, 5);
        await sleep(3000);
        const area = [at.window.x, at.window.y, at.window.w, at.window.h];
        log(`round ${round} ${name}: start`);
        row.start = await tell("run", 6000, 40_000, pic("start"), ...area, "open", "-n", "-a", app);
        const win = await windowOf(app);
        row.window = win;
        const point = (rect) => [win.x + rect.x + rect.w / 2, win.y + rect.y + rect.h / 2];
        const inChat = [win.x + at.chat.x, win.y + at.chat.y, at.chat.w, at.chat.h];
        await tell("act", "move", 5, 5);
        await sleep(20_000);
        row.memoryStart = memory(app);
        row.idle = await processor(app, 60_000);
        log(`  idle ${JSON.stringify(row.idle)} memory ${row.memoryStart.footprintMB}`);
        // Two chats write; neither is on screen.
        await writing(["writerA", "writerB"]);
        await sleep(5000);
        row.twoWriting = await processor(app, 60_000);
        await stopWriting(["writerA", "writerB"]);
        log(`  two writing ${JSON.stringify(row.twoWriting)}`);
        // Opening chats: the first time in this run, then again.
        for (const key of [
          "toolsA",
          "longB",
          "toolsB",
          "longA",
          "toolsA",
          "longB",
          "toolsB",
          "longA",
        ]) {
          const result = await tell(
            "run",
            1200,
            12_000,
            pic(`open${row.open.length}-${key}`),
            ...inChat,
            "click",
            ...point(at[key]),
          );
          row.open.push({ key, ...result });
          await sleep(500);
        }
        // Up through the long chat and down again, 120 events a second like a trackpad.
        const middle = [inChat[0] + inChat[2] / 2, inChat[1] + inChat[3] / 2];
        for (const step of [40, 40, -40, -40]) {
          const before = processes(app);
          const result = await tell(
            "run",
            600,
            12_000,
            pic(`scroll${row.scroll.length}`),
            ...inChat,
            "wheel",
            ...middle,
            step,
            360,
            8.333,
          );
          const after = processes(app);
          const sum = (p) => p.own.reduce((total, r) => total + r.seconds, 0);
          row.scroll.push({ step, cpuSeconds: +(sum(after) - sum(before)).toFixed(2), ...result });
          await sleep(500);
        }
        // One writes in the chat on screen.
        await tell("act", "click", ...point(at.writerOpen));
        await sleep(3000);
        await writing(["writerOpen"]);
        await sleep(5000);
        await tell("act", "move", 5, 5);
        row.openWriting = await processor(app, 60_000);
        row.writingFrames = await tell("run", 60_000, 10_000, pic("writing"), ...inChat, "none");
        await stopWriting(["writerOpen"]);
        log(`  open writing ${JSON.stringify(row.openWriting)}`);
        // Back to the chat the next start opens.
        await tell("act", "click", ...point(at.longA));
        await sleep(4000);
        row.memoryEnd = memory(app);
        await tell("shot", `${name}-${round}-end.png`);
      } catch (error) {
        row.error = error.stack;
        log(`  failed: ${error.stack}`);
        await stopWriting(["writerA", "writerB", "writerOpen"]);
      }
      save();
    }
  }
  await quit(APPS.electron.app);
  await quit(APPS.gpui.app);
  await client.close();
}

// ---- the owner's keyboard: macOS's own Vietnamese Telex, with real key presses -----------------
const TELEX = "com.apple.inputmethod.VietnameseIM.VietnameseTelex";
const press = (...args) => {
  const text = execFileSync(process.env.KEYS, args, { encoding: "utf8" }).trim();
  if (text) log(`  keys ${args.slice(0, 2).join(" ")}: ${text.replaceAll("\n", " / ")}`);
};
/** Telex as the owner types it, and what must come out. */
const TELEX_LINES = [
  ["slow", 140, "tieengs Vieetj raats hay", "tiếng Việt rất hay"],
  ["marks-last", 90, "dduwowngf phoos nguwowif", "đường phố người"],
  ["fast", 12, "chungs tooi ddang lamf vieecj", "chúng tôi đang làm việc"],
];

async function telex() {
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  const client = await connect();
  press("sources", "vietnam");
  const shot = (name) => tell("shot", `telex-${name}.png`);
  /** The text box's own words, through the clipboard; pictures show the word being built. */
  const copied = (name, label) => {
    execFileSync("pbcopy", { input: "(nothing copied)" });
    press("type", 60, " ");
    press("press", "cmd-a", "cmd-c");
    const text = execFileSync("sh", ["-c", "sleep 0.3; LANG=en_US.UTF-8 pbpaste"], {
      encoding: "utf8",
    });
    log(`  telex ${name} ${label}: ${JSON.stringify(text.normalize("NFC"))}`);
  };
  const lines = async (name, clear) => {
    // The first word after the switch wakes the keyboard up.
    press("type", 140, "xin ");
    await sleep(1500);
    await clear();
    for (const [label, gap, keys] of TELEX_LINES) {
      // Once in the middle of a word, to see the word being built.
      press("type", gap, keys.slice(0, 4));
      await sleep(400);
      await shot(`${name}-${label}-half`);
      press("type", gap, keys.slice(4));
      await sleep(700);
      await shot(`${name}-${label}`);
      copied(name, label);
      await clear();
    }
    // Correcting inside a word: two letters away, then on.
    press("type", 90, "tieengs");
    press("press", "backspace", "backspace");
    press("type", 90, "ngs");
    await sleep(500);
    await shot(`${name}-corrected`);
    copied(name, "corrected");
    await clear();
    // Arrow into a finished word and add a mark there.
    press("type", 90, "viet nam ");
    press("press", "left", "left", "left", "left", "left", "left");
    press("type", 90, "e");
    await sleep(500);
    await shot(`${name}-inside`);
    copied(name, "inside");
    await clear();
  };
  const clear = async () => {
    // A space ends the word being built; only then does Select all take everything.
    press("type", 60, " ");
    await sleep(200);
    press("press", "cmd-a");
    await sleep(200);
    press("press", "backspace");
    await sleep(400);
  };
  // TextEdit first: it shows whether this Mac's Telex works at all.
  try {
    press("select", TELEX);
    await sleep(1000);
    execFileSync("open", ["-a", "TextEdit"]);
    await sleep(4000);
    press("press", "cmd-n");
    await sleep(2000);
    await lines("textedit", clear);
    execFileSync("pkill", ["-9", "-x", "TextEdit"]);
  } catch (error) {
    log(`telex textedit: ${error.message}`);
  }
  for (const name of ["electron", "gpui"]) {
    const { app } = APPS[name];
    const at = places[name];
    if (!at) continue;
    try {
      await quit(APPS.electron.app);
      await quit(APPS.gpui.app);
      press("select", TELEX);
      await tell("act", "open", "-n", "-a", app);
      const win = await windowOf(app);
      await sleep(12_000);
      const click = (rect) =>
        tell("act", "click", win.x + rect.x + rect.w / 2, win.y + rect.y + rect.h / 2);
      await click(at.writerOpen);
      await sleep(4000);
      await click(at.composer);
      await sleep(800);
      await lines(name, clear);
      // Enter right after the last letter: does the whole word go out?
      press("type", 60, "xin chaof Vieetj");
      press("press", "enter");
      await sleep(2500);
      await shot(`${name}-sent`);
      const page = await client.fetchAgentTimeline(seed.chats.writerOpen.agentId, { limit: 10 });
      const sent = page.entries.map((e) => e.item).filter((i) => i.type === "user_message");
      log(`  telex ${name} sent: ${JSON.stringify(sent.at(-1)?.text)}`);
      await client.cancelAgent(seed.chats.writerOpen.agentId).catch(() => {});
      // The search box of the command center.
      press("press", "cmd-k");
      await sleep(1200);
      press("type", 90, "tieengs Vieetj");
      await sleep(700);
      await shot(`${name}-palette`);
      press("press", "escape", "escape");
    } catch (error) {
      log(`telex ${name}: ${error.stack}`);
      await shot(`${name}-failed`);
    }
  }
  press("select", "com.apple.keylayout.US");
  await quit(APPS.electron.app);
  await quit(APPS.gpui.app);
  await client.close();
}

/** One minute each, with the background picture chosen in the pictures phase: does it cost more? */
async function background() {
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  const client = await connect();
  const { agentId } = seed.chats.writerOpen;
  const results = [];
  for (const name of ["electron", "gpui", "gpui", "electron"]) {
    const { app } = APPS[name];
    const at = places[name];
    if (!at) continue;
    try {
      await tell("act", "open", "-n", "-a", app);
      const win = await windowOf(app);
      await sleep(20_000);
      const row = { app: name, idle: await processor(app, 40_000) };
      const rect = at.writerOpen;
      await tell("act", "click", win.x + rect.x + rect.w / 2, win.y + rect.y + rect.h / 2);
      await sleep(3000);
      await client.sendAgentMessage(agentId, "Write for a long time");
      await sleep(5000);
      await tell("act", "move", 5, 5);
      row.openWriting = await processor(app, 60_000);
      await tell("shot", `background-${results.length}-${name}.png`);
      await client.cancelAgent(agentId).catch(() => {});
      results.push(row);
      log(`background ${JSON.stringify(row)}`);
    } catch (error) {
      log(`background ${name}: ${error.stack}`);
    }
    await quit(app);
    writeFileSync(path.join(out, "background.json"), JSON.stringify(results));
  }
  await client.close();
}

/** Where the processor time goes: with less motion, with the app hidden, and by thread. */
async function profile() {
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  const client = await connect();
  const { agentId } = seed.chats.writerOpen;
  const other = [seed.chats.writerA.agentId, seed.chats.writerB.agentId];
  const rows = [];
  for (const motion of (process.env.MOTION ?? "full,reduced").split(",")) {
    execFileSync("sudo", [
      "defaults",
      "write",
      "/Users/runner/Library/Preferences/com.apple.universalaccess",
      "reduceMotion",
      "-bool",
      String(motion === "reduced"),
    ]);
    execFileSync("sudo", [
      "chown",
      "runner",
      "/Users/runner/Library/Preferences/com.apple.universalaccess.plist",
    ]);
    execFileSync("killall", ["cfprefsd"]);
    await sleep(2000);
    for (const name of (process.env.ONLY ?? "gpui,electron").split(",")) {
      const { app } = APPS[name];
      const row = { motion, app: name };
      rows.push(row);
      try {
        await quit(APPS.electron.app);
        await quit(APPS.gpui.app);
        await tell("act", "open", "-n", "-a", app);
        const win = await windowOf(app);
        await sleep(15_000);
        const at = places[name].writerOpen;
        await tell("act", "click", win.x + at.x + at.w / 2, win.y + at.y + at.h / 2);
        await sleep(20_000);
        await tell("act", "move", 5, 5);
        const look = async (label, seconds = 40) => {
          row[label] = (await processor(app, seconds * 1000)).appSecPerMin;
          if (motion === "full") {
            for (const { pid } of processes(app)
              .own.toSorted((a, b) => b.seconds - a.seconds)
              .slice(0, 2))
              execFileSync(
                "sample",
                [
                  String(pid),
                  "6",
                  "-mayDie",
                  "-file",
                  path.join(out, `sample-${name}-${label}-${pid}.txt`),
                ],
                { timeout: 90_000 },
              );
          }
          await tell("shot", `profile-${motion}-${name}-${label}.png`);
          log(`  ${motion} ${name} ${label} ${row[label]}`);
        };
        await look("idle");
        for (const id of other) await client.sendAgentMessage(id, "Write for a long time");
        await sleep(4000);
        await look("unseen");
        for (const id of other) await client.cancelAgent(id).catch(() => {});
        await sleep(3000);
        await client.sendAgentMessage(agentId, "Write for a long time");
        await sleep(4000);
        await look("onScreen");
        execFileSync(
          "osascript",
          [
            "-e",
            `tell application "System Events" to set visible of (first process whose unix id is ${mainPid(app)}) to false`,
          ],
          { timeout: 20_000 },
        );
        await sleep(3000);
        await look("hidden");
      } catch (error) {
        row.error = error.message;
        log(`  ${motion} ${name}: ${error.stack}`);
      }
      for (const id of [...other, agentId]) await client.cancelAgent(id).catch(() => {});
      writeFileSync(path.join(out, "profile.json"), JSON.stringify(rows, null, 1));
    }
  }
  await quit(APPS.electron.app);
  await quit(APPS.gpui.app);
  await client.close();
}

const crashes = () => {
  const dir = path.join(process.env.HOME, "Library/Logs/DiagnosticReports");
  return existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith(".ips")) : [];
};
/** What Cmd+Q does, quiet and while a chat writes, and whether the app crashes on the way. */
async function quitting() {
  const client = await connect();
  const { agentId } = seed.chats.writerOpen;
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  for (const name of ["electron", "gpui"]) {
    const { app } = APPS[name];
    for (const writing of [false, true, false, true, false, true]) {
      try {
        await quit(APPS.electron.app);
        await quit(APPS.gpui.app);
        const known = crashes().length;
        await tell("act", "open", "-n", "-a", app);
        const win = await windowOf(app);
        await sleep(12_000);
        const at = places[name].writerOpen;
        await tell("act", "click", win.x + at.x + at.w / 2, win.y + at.y + at.h / 2);
        await sleep(3000);
        if (writing) await client.sendAgentMessage(agentId, "Write for a long time");
        await sleep(15_000);
        const before = Boolean(mainPid(app));
        press("press", "cmd-q");
        await sleep(2500);
        await tell("shot", `quit-${name}-${writing ? "writing" : "quiet"}.png`);
        const once = Boolean(mainPid(app));
        if (once) press("press", "cmd-q");
        await sleep(4000);
        const twice = Boolean(mainPid(app));
        await sleep(12_000);
        log(
          `  quit ${name} ${writing ? "writing" : "quiet"}: running before ${before}, after one press ${once}, after two ${twice}, new crash reports ${crashes().length - known}`,
        );
      } catch (error) {
        log(`  quit ${name}: ${error.stack}`);
      }
      await client.cancelAgent(agentId).catch(() => {});
    }
  }
  await client.close();
}

/** Nothing left over from a job that was stopped. */
async function clean() {
  await quit(APPS.electron.app);
  await quit(APPS.gpui.app);
  await quit(DRIVER_APP);
  const client = await connect();
  for (const { agentId } of Object.values(seed.chats))
    await client.cancelAgent(agentId).catch(() => {});
  await client.close();
}

/** The native app of upstream has no driver and starts with its chat list closed: open it by hand. */
async function show() {
  const { app } = APPS.gpui;
  const row = { x: 43, y: 231, w: 200, h: 36 };
  writeFileSync(
    path.join(out, "places.json"),
    JSON.stringify({ gpui: { writerOpen: row }, electron: { writerOpen: row } }),
  );
  await tell("act", "open", "-n", "-a", app);
  const win = await windowOf(app);
  await sleep(20_000);
  await tell("shot", "show-first.png");
  await tell("act", "click", win.x + 94, win.y + 18);
  await sleep(3000);
  await tell("shot", "show-list.png");
  await tell("act", "click", win.x + 143, win.y + 249);
  await sleep(4000);
  await tell("shot", "show-chat.png");
  await quit(app);
}

/** The native app's chat list after a restart: how many chats, and what its log says. */
async function list() {
  for (const wait of [15_000, 45_000]) {
    const app = await openGpui();
    await sleep(wait);
    const rows = (await app.rects("sidebar-workspace-row-")).length;
    log(`  chats in the list after ${wait / 1000} s: ${rows}`);
    await app.shot(path.join(out, `list-${wait}.png`));
    writeFileSync(path.join(out, `list-${wait}.json`), JSON.stringify(await app.logs(), null, 1));
    await app.close();
  }
}

/** A hard flick of the wheel in a long chat: does the page stay empty? */
async function jump() {
  const places = JSON.parse(readFileSync(path.join(out, "places.json"), "utf8"));
  for (const name of ["electron", "gpui"]) {
    const { app } = APPS[name];
    try {
      await quit(app);
      await tell("act", "open", "-n", "-a", app);
      const win = await windowOf(app);
      await sleep(15_000);
      const at = places[name].longA;
      await tell("act", "click", win.x + at.x + at.w / 2, win.y + at.y + at.h / 2);
      await sleep(4000);
      const middle = [win.x + 760, win.y + 450];
      for (const [turn, step] of [300, 300, 300, -300, -300].entries()) {
        await tell("act", "wheel", ...middle, step, 60, 8.333);
        await sleep(700);
        await tell("shot", `jump-${name}-${turn}-a.png`);
        await sleep(6000);
        await tell("shot", `jump-${name}-${turn}-b.png`);
      }
    } catch (error) {
      log(`jump ${name}: ${error.stack}`);
    }
    await quit(app);
  }
}

const phases = {
  jump,
  show,
  list,
  clean,
  quitting,
  calibrate,
  measure,
  telex,
  background,
  profile,
  // The lab plugin, on or off for both apps.
  plugin: async () => {
    const client = await connect();
    await client.patchDaemonConfig({ pluginsEnabled: roundsArg === "on" });
    await client.close();
  },
  extras: () =>
    extras({
      APPS,
      places: JSON.parse(readFileSync(path.join(out, "places.json"), "utf8")),
      seed,
      log,
      sleep,
      press,
      tell,
      quit,
      windowOf,
      mainPid,
      connect,
    }),
};
if (existsSync(path.join(import.meta.dirname, "pictures.mjs"))) {
  phases.pictures = async () => {
    const { pictures } = await import("./pictures.mjs");
    await pictures({ OPEN, seed, out, log, rowId, sleep, connect });
  };
}
try {
  log(JSON.stringify(await tell("mode", 1920, 1080)));
  log(JSON.stringify(await tell("info")));
  log(`phase ${phase}`);
  await phases[phase]();
} finally {
  screen.stdin.end();
}
process.exit(0);
