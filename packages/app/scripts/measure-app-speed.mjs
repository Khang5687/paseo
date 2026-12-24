// One table of how long the app takes at the jobs people do all day, for a host with many chats.
//
//   node packages/app/scripts/measure-app-speed.mjs --url http://127.0.0.1:6812 --world world.json \
//     [--size phone|ipad] [--runs 3] [--only cold,open-short,...] [--rtt 80] [--budgets native|web] [--renders]
//     [--profile <dir>] [--json <file>]
//
// seed-app-speed.mjs fills a throwaway host with test chats and writes `world.json`.
//
// Two clocks, because a busy machine lies: `seen` is wall time from the tap to the frame that shows the result, `work`
// is CPU time of the page's main thread until the page is quiet again. Compare `work` and the counts between builds
// measured at different loads, and `seen` only on a quiet machine. Web numbers, not phone numbers.
//
// The phone and iPad apps keep fewer chats mounted than the web app. `--budgets native` (the default) makes the web
// bundle use the native numbers, so switching costs what it costs there; `web` measures the web app as it ships.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    world: { type: "string" },
    size: { type: "string", default: "phone" },
    runs: { type: "string", default: "3" },
    only: { type: "string" },
    rtt: { type: "string", default: "0" },
    budgets: { type: "string", default: "native" },
    cpu: { type: "string" },
    renders: { type: "boolean", default: false },
    profile: { type: "string" },
    json: { type: "string" },
    client: {
      type: "string",
      default: new URL("../../client/dist/daemon-client.js", import.meta.url).pathname,
    },
  },
});
if (!args.url || !args.world) throw new Error("--url and --world are required");

const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, cpu: 4 },
  ipad: { viewport: { width: 1180, height: 820 }, cpu: 2 },
};
const size = SIZES[args.size];
if (!size) throw new Error(`--size must be one of ${Object.keys(SIZES).join(", ")}`);
const compact = args.size === "phone";
const cpu = Number(args.cpu ?? size.cpu);
const runs = Number(args.runs);
const rtt = Number(args.rtt);
const only = args.only ? new Set(args.only.split(",")) : null;
const world = JSON.parse(readFileSync(args.world, "utf8"));
const { serverId } = world;
const chats = world.made;
const deckKey = (chat) => `workspace-deck-entry-${serverId}:${chat.workspaceId}`;
const rowKey = (chat) => `sidebar-workspace-row-${serverId}:${chat.workspaceId}`;

/** Runs in the page before the app. Counts what the app does and tells when a result is on screen. */
function installMeter() {
  const meter = {
    sent: 0,
    received: 0,
    bytes: 0,
    mutations: 0,
    lastChange: 0,
    armed: null,
    keys: [],
    types: {},
  };
  globalThis.__speed = meter;
  const NativeWebSocket = globalThis.WebSocket;
  const length = (data) =>
    typeof data === "string" ? data.length : (data?.byteLength ?? data?.size ?? 0);
  globalThis.WebSocket = class extends NativeWebSocket {
    constructor(...rest) {
      super(...rest);
      this.addEventListener("message", (event) => {
        meter.received += 1;
        meter.bytes += length(event.data);
        if (typeof event.data === "string") {
          const type = /"type":"(?!session")([^"]+)"/.exec(event.data.slice(0, 400))?.[1] ?? "?";
          const seen = (meter.types[type] ??= { count: 0, bytes: 0 });
          seen.count += 1;
          seen.bytes += event.data.length;
        }
      });
    }
    send(data) {
      meter.sent += 1;
      super.send(data);
    }
  };
  const observe = () => {
    new MutationObserver((records) => {
      meter.mutations += records.length;
      meter.lastChange = performance.now();
    }).observe(document, { subtree: true, childList: true, characterData: true });
  };
  observe();
  meter.shown = (selector) =>
    [...document.querySelectorAll(selector)].some((element) => {
      const box = element.getBoundingClientRect();
      return (
        box.width > 0 &&
        box.height > 0 &&
        box.right > 0 &&
        box.bottom > 0 &&
        box.left < innerWidth &&
        box.top < innerHeight
      );
    });
  meter.reset = () => {
    meter.sent = meter.received = meter.bytes = meter.mutations = 0;
    meter.types = {};
    if (globalThis.__renders)
      Object.assign(globalThis.__renders, { renders: 0, mounts: 0, commits: 0, names: {} });
    meter.start = null;
    meter.seen = null;
    meter.frames = [];
  };
  // The clock starts at the finger, not at the test runner's command.
  for (const type of ["pointerdown", "keydown"]) {
    addEventListener(type, () => (meter.start ??= performance.now()), true);
  }
  meter.watch = (condition) => {
    const test = new Function("meter", `return (${condition});`);
    const tick = (now) => {
      if (meter.start !== null && test(meter)) {
        meter.seen = performance.now();
        return;
      }
      requestAnimationFrame(tick, now);
    };
    requestAnimationFrame(tick);
  };
  meter.recordFrames = () => {
    let last = performance.now();
    let running = true;
    const tick = () => {
      const now = performance.now();
      meter.frames.push(now - last);
      last = now;
      if (running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => (running = false);
  };
  meter.recordKeys = () => {
    addEventListener(
      "keydown",
      () => {
        const start = performance.now();
        const channel = new MessageChannel();
        channel.port1.addEventListener("message", () => meter.keys.push(performance.now() - start));
        channel.port1.start();
        requestAnimationFrame(() => channel.port2.postMessage(0));
      },
      true,
    );
  };
}

/**
 * Runs in the page before the app, with `--renders`. Counts how often React ran each component, by reading what every
 * commit changed. It walks the tree on each commit, so the times of such a run mean nothing.
 */
function installRenderCounter() {
  const counter = { renders: 0, mounts: 0, commits: 0, names: {} };
  globalThis.__renders = counter;
  const PERFORMED_WORK = 1;
  const nameOf = ({ type }) => {
    const component = type?.render ?? type?.type?.render ?? type?.type ?? type;
    const name = component?.displayName || component?.name || "";
    // A minified name says nothing; the start of the source finds the component in the bundle.
    return name.length > 3 ? name : `${name} ${String(component).slice(0, 160)}`;
  };
  const visit = (fiber) => {
    const before = fiber.alternate;
    const isComponent = [0, 1, 11, 14, 15].includes(fiber.tag);
    if (isComponent && fiber.flags & PERFORMED_WORK) {
      counter.renders += 1;
      if (!before) counter.mounts += 1;
      const name = nameOf(fiber);
      counter.names[name] = (counter.names[name] ?? 0) + 1;
    }
    if (before && before.child === fiber.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child);
  };
  globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      counter.commits += 1;
      visit(root.current);
    },
  };
}

const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : NaN;
};

const rows = new Map();
function record(part, sample) {
  if (!rows.has(part)) rows.set(part, []);
  rows.get(part).push(sample);
}

const browser = await chromium.launch();
const wanted = (part) => !only || only.has(part);

// The bundle holds one limit per platform, the phone's first (resource-budget-tables.ts).
const CHAT_LIMITS = /workspaceDeckRetentionLimit: ?(\d+)/g;
async function applyNativeBudgets(context) {
  await context.route(/\/_expo\/static\/js\/web\/.*\.js/, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    if (!body.includes("workspaceDeckRetentionLimit")) return route.fulfill({ response });
    const limits = [...body.matchAll(CHAT_LIMITS)].map((match) => match[1]);
    if (limits.length < 2) throw new Error(`the bundle has ${limits.length} chat limits, not 2`);
    const limit = limits[args.size === "ipad" ? limits.length - 2 : 0];
    return route.fulfill({
      response,
      body: body.replace(CHAT_LIMITS, `workspaceDeckRetentionLimit:${limit}`),
    });
  });
}

async function openDevice(storageState, slowdown = cpu) {
  const context = await browser.newContext({
    viewport: size.viewport,
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
    storageState,
  });
  await context.addInitScript(installMeter);
  if (args.renders) await context.addInitScript(installRenderCounter);
  if (args.budgets === "native") await applyNativeBudgets(context);
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  const cdp = await context.newCDPSession(page);
  // Thread time leaves out the time other programs held the processor.
  await cdp.send("Performance.enable", { timeDomain: "threadTicks" });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: slowdown });
  if (rtt > 0) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: rtt,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }
  return { context, page, cdp };
}

async function work(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const value = (name) => metrics.find((metric) => metric.name === name)?.value ?? 0;
  return {
    task: value("TaskDuration") * 1000,
    script: value("ScriptDuration") * 1000,
    layout: (value("LayoutDuration") + value("RecalcStyleDuration")) * 1000,
  };
}

/** Quiet: nothing on the page changed for a while. A chat that streams never gets quiet, hence the cap. */
async function settle(page, quietMs = 500, capMs = 20_000) {
  await page.waitForFunction(
    ([quiet, cap, from]) => {
      const now = performance.now();
      globalThis.__speed.settleFrom ??= {};
      const start = (globalThis.__speed.settleFrom[from] ??= now);
      return now - Math.max(start, globalThis.__speed.lastChange) > quiet || now - start > cap;
    },
    [quietMs, capMs, randomUUID()],
    { polling: 100, timeout: capMs + 60_000 },
  );
}

async function withProfile(device, part, run) {
  if (!args.profile) return run();
  await device.cdp.send("Profiler.enable");
  await device.cdp.send("Profiler.setSamplingInterval", { interval: 500 });
  await device.cdp.send("Profiler.start");
  try {
    return await run();
  } finally {
    const { profile } = await device.cdp.send("Profiler.stop");
    mkdirSync(args.profile, { recursive: true });
    writeFileSync(
      `${args.profile}/${args.size}-${part}-${rows.get(part)?.length ?? 0}.cpuprofile`,
      JSON.stringify(profile),
    );
  }
}

/** Do `act`, wait until `condition` is on screen, then until the page is quiet. */
async function measure(device, part, condition, act) {
  const { page, cdp } = device;
  await settle(page);
  await withProfile(device, part, async () => {
    await page.evaluate((when) => {
      globalThis.__speed.reset();
      globalThis.__speed.watch(when);
    }, condition);
    const before = await work(cdp);
    await act();
    await page.waitForFunction(() => globalThis.__speed.seen !== null, null, { polling: 50 });
    await settle(page);
    const after = await work(cdp);
    const counts = await page.evaluate(() => {
      const { start, seen, sent, received, bytes, mutations, types } = globalThis.__speed;
      return {
        seen: seen - start,
        sent,
        received,
        bytes,
        mutations,
        types,
        react: globalThis.__renders,
      };
    });
    record(part, {
      ...counts,
      work: after.task - before.task,
      script: after.script - before.script,
      layout: after.layout - before.layout,
    });
  });
}

const shown = (testId) => `meter.shown('[data-testid="${testId}"]')`;
const chatShown = (chat) =>
  `meter.shown('[data-testid="${deckKey(chat)}"] [data-testid="assistant-message"]')`;
const tap = (page, testId) => page.locator(`[data-testid="${testId}"]:visible`).first().tap();

async function coldStart(storageState, part, path) {
  const device = await openDevice(storageState);
  const { page, cdp } = device;
  await withProfile(device, part, async () => {
    await page.goto(`${args.url}${path}`, { waitUntil: "commit" });
    await page.evaluate((when) => {
      globalThis.__speed.start = 0;
      globalThis.__speed.seen = null;
      globalThis.__speed.watch(when);
    }, `meter.shown('[data-testid="assistant-message"]') && meter.shown('[data-testid="message-input-root"]')`);
    await page.waitForFunction(() => globalThis.__speed.seen !== null, null, { polling: 50 });
    await settle(page, 1000);
    const total = await work(cdp);
    const counts = await page.evaluate(() => {
      const { seen, sent, received, bytes, mutations, types } = globalThis.__speed;
      return { seen, sent, received, bytes, mutations, types, react: globalThis.__renders };
    });
    record(part, { ...counts, work: total.task, script: total.script, layout: total.layout });
  });
  return device;
}

async function openSidebar(page) {
  if (!compact) return;
  await tap(page, "menu-button");
  await page.locator('[data-testid^="sidebar-workspace-row-"]:visible').first().waitFor();
  await settle(page, 300);
}

/** Tap the chat's own row, so the measured time is the tap to the chat and not the scrolling before it. */
async function openChat(device, part, chat) {
  const { page } = device;
  await openSidebar(page);
  const row = page.locator(`[data-testid="${rowKey(chat)}"]`).first();
  // Each project shows its first rows and a link for the rest.
  const more = page.getByText(/^Show \d+ more$/);
  while (!(await row.count()) && (await more.count())) await more.first().click();
  await settle(page);
  await row.scrollIntoViewIfNeeded();
  await measure(device, part, chatShown(chat), () => row.tap());
}

const measureScroll = async (device) => {
  const { page, cdp } = device;
  await settle(page);
  await withProfile(device, "scroll", async () => {
    await page.evaluate(() => {
      globalThis.__speed.reset();
      globalThis.__stopFrames = globalThis.__speed.recordFrames();
    });
    const before = await work(cdp);
    for (const yDistance of [2500, 2500, 2500, -2500, -2500, -2500]) {
      await cdp.send("Input.synthesizeScrollGesture", {
        x: Math.round(size.viewport.width * 0.6),
        y: Math.round(size.viewport.height / 2),
        yDistance,
        speed: 3000,
        gestureSourceType: "touch",
      });
    }
    const after = await work(cdp);
    const result = await page.evaluate(() => {
      globalThis.__stopFrames();
      const { frames, sent, received, bytes, mutations, types } = globalThis.__speed;
      return { frames, sent, received, bytes, mutations, types };
    });
    const total = result.frames.reduce((sum, frame) => sum + frame, 0);
    const missed = result.frames.reduce(
      (sum, frame) => sum + Math.max(0, Math.round(frame / 16.7) - 1),
      0,
    );
    record("scroll", {
      ...result,
      frames: undefined,
      seen: Math.max(...result.frames),
      missedFrames: missed,
      missedShare: missed / (total / 16.7),
      work: after.task - before.task,
      script: after.script - before.script,
      layout: after.layout - before.layout,
    });
  });
};

const TYPED = "the quick brown fox jumps over";
async function measureTyping(device, part) {
  const { page, cdp } = device;
  const input = page.locator("[data-prompt-editor]:visible").first();
  await input.tap();
  await page.evaluate(() => globalThis.__speed.recordKeys());
  await withProfile(device, part, async () => {
    await page.evaluate(() => {
      globalThis.__speed.reset();
      globalThis.__speed.keys = [];
    });
    const before = await work(cdp);
    await page.keyboard.type(TYPED, { delay: 120 });
    await page.waitForTimeout(300);
    const after = await work(cdp);
    const result = await page.evaluate(() => {
      const { keys, sent, received, bytes, mutations, types } = globalThis.__speed;
      return { keys, sent, received, bytes, mutations, types, react: globalThis.__renders };
    });
    const sorted = [...result.keys].sort((a, b) => a - b);
    record(part, {
      ...result,
      keys: undefined,
      seen: median(result.keys),
      worst: sorted.at(-1),
      work: (after.task - before.task) / TYPED.length,
      script: (after.script - before.script) / TYPED.length,
      layout: (after.layout - before.layout) / TYPED.length,
    });
  });
  await input.fill("");
}

const { DaemonClient } = await import(args.client);
async function withStreams(run) {
  const client = new DaemonClient({
    url: `${args.url.replace(/^http/, "ws")}/ws`,
    clientId: `speed-${randomUUID()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  await client.connect();
  try {
    await Promise.all(
      world.streaming.map((id) => client.sendAgentMessage(id, "Keep going until I stop you.")),
    );
    await run();
  } finally {
    await Promise.all(world.streaming.map((id) => client.cancelAgent(id).catch(() => {})));
    await client.close();
  }
}

const chatPath = (chat) => `/h/${serverId}/workspace/${chat.workspaceId}`;

for (let run = 0; run < runs; run += 1) {
  const pick = (index) => chats[(run * 7 + index) % chats.length];
  const home = pick(3);
  // The first visit fills the browser's caches and storage; the second is what a device that has the app does.
  const first = await openDevice(undefined, 1);
  // A busy computer can miss the page's one short check for the host behind it; load it again then.
  for (let left = 4; ; left -= 1) {
    await first.page.goto(`${args.url}${chatPath(home)}`);
    try {
      await first.page
        .locator('[data-testid="assistant-message"]:visible')
        .first()
        .waitFor({ timeout: 60_000 });
      break;
    } catch (error) {
      if (left > 0) continue;
      await first.page.screenshot({ path: `${args.profile ?? "."}/speed-failed-first-visit.png` });
      throw error;
    }
  }
  await settle(first.page, 1500);
  const state = await first.context.storageState({ indexedDB: true });
  await first.context.close();

  const device = await coldStart(state, "cold", "/");
  const { page } = device;
  // A part that fails leaves its picture and a fresh page for the next one.
  const part = async (name, measurePart) => {
    if (!wanted(name)) return;
    try {
      await measurePart();
    } catch (error) {
      const path = `${args.profile ?? "."}/failed-${args.size}-${name}.png`;
      await page.screenshot({ path }).catch(() => {});
      console.error(`run ${run + 1}, ${name}: ${error.stack ?? error}`);
      await page.goto(`${args.url}${chatPath(home)}`);
      await page.locator('[data-testid="assistant-message"]:visible').first().waitFor();
      await settle(page, 1500);
    }
  };

  if (compact)
    await part("sidebar", async () => {
      await measure(
        device,
        "sidebar",
        `[...document.querySelectorAll('[data-testid^="sidebar-workspace-row-"]')].some((row) => { const box = row.getBoundingClientRect(); return box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1; })`,
        () => tap(page, "menu-button"),
      );
      await page
        .locator(`[data-testid="${rowKey(home)}"]`)
        .first()
        .tap();
      await settle(page);
    });
  await part("open-short", async () => {
    for (const index of [20, 21, 22]) await openChat(device, "open-short", pick(index));
  });
  await part("open-long", () => openChat(device, "open-long", world.big));
  await part("scroll", async () => {
    if (!wanted("open-long")) await openChat(device, "open-long", world.big);
    await measureScroll(device);
  });
  await part("switch-back", async () => {
    await openChat(device, "switch-back-setup", pick(20));
    await openChat(device, "switch-back-setup", pick(21));
    await openChat(device, "switch-back", pick(20));
    await openChat(device, "switch-back", pick(21));
  });
  await part("type-idle", () => measureTyping(device, "type-idle"));
  await part("type-streams", () =>
    withStreams(async () => {
      await page.waitForTimeout(1500);
      await measureTyping(device, "type-streams");
    }),
  );
  await part("changes", async () => {
    const withDiff = chats.find((chat) => chat.project === chats[0].project && chat !== home);
    await openChat(device, "changes-setup", withDiff);
    await measure(
      device,
      "changes",
      `meter.shown('[data-testid^="diff-file-"]') || meter.shown('[data-testid="git-diff-scroll"] canvas')`,
      () => tap(page, "workspace-explorer-toggle"),
    );
    // On a phone the open panel covers the first button and has one of its own.
    await page.locator('[data-testid="workspace-explorer-toggle"]:visible').last().tap();
    await settle(page);
  });
  await part("search", async () => {
    await openSidebar(page);
    await measure(device, "search-open", shown("command-center-input"), () =>
      tap(page, "sidebar-search"),
    );
    await measure(
      device,
      "search-type",
      `document.querySelector('[data-testid="command-center-input"]').value === "invoice" && meter.shown('[data-testid^="command-center-workspace-"]')`,
      () => page.keyboard.type("invoice", { delay: 60 }),
    );
    await page.keyboard.press("Escape");
    await settle(page);
  });
  await part("needs-you", async () => {
    const chip = page.locator('[data-testid="sidebar-project-chip-needs-you"]:visible');
    if (compact && !(await chip.count())) await openSidebar(page);
    await measure(device, "needs-you", `meter.shown('[data-testid^="needs-you-chat-"]')`, () =>
      tap(page, compact ? "sidebar-project-chip-needs-you" : "sidebar-project-rail-needs-you"),
    );
    await page.goBack();
    await settle(page);
  });
  await part("board", async () => {
    await openSidebar(page);
    await measure(device, "board", shown("board-screen"), () => tap(page, "sidebar-board"));
  });
  await device.context.close();
}
await browser.close();

const ms = (value) => (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10);
const table = [];
for (const [part, samples] of rows) {
  if (part.endsWith("-setup")) continue;
  const of = (key) => median(samples.map((sample) => sample[key]));
  table.push({
    part,
    runs: samples.length,
    "seen ms": ms(of("seen")),
    "work ms": ms(of("work")),
    "script ms": ms(of("script")),
    "layout ms": ms(of("layout")),
    sent: of("sent"),
    received: of("received"),
    KB: Math.round(of("bytes") / 1024),
    mutations: of("mutations"),
    ...(args.renders
      ? { renders: median(samples.map((sample) => sample.react?.renders ?? NaN)) }
      : {}),
    missed: samples[0].missedShare === undefined ? "" : `${Math.round(of("missedShare") * 100)}%`,
  });
}
console.log(
  `${args.size}, ${chats.length} chats, CPU ${cpu}x slower, ${rtt} ms round trip, load ${loadavg()[0].toFixed(1)}`,
);
console.table(table);
if (args.json)
  writeFileSync(
    args.json,
    JSON.stringify({ args, load: loadavg(), rows: Object.fromEntries(rows) }, null, 1),
  );
process.exit(0);
