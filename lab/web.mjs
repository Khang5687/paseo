// web.mjs <variant>...: Find in the browser at each width, on a quiet and on a busy host. Samples to /tmp/out/web.json.
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";
import {
  OUT,
  seed,
  startHost,
  startLoad,
  stopHost,
  stopLoad,
  timeHost,
  waitForIndex,
} from "./host.mjs";
import { readSearch, readStep } from "./read.mjs";
import { PORT, WORDS } from "./words.mjs";

const variants = process.argv.slice(2);
const rounds = Number(process.env.ROUNDS ?? 5);
const SIZES = {
  390: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  820: { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
  1440: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};
const widths = process.env.WIDTHS?.split(" ") ?? Object.keys(SIZES);
const isFull = widths.includes("1440");
mkdirSync(`${OUT}/pictures`, { recursive: true });

/** Runs in the page before the app: notes every change of the find bar's words and of the marked match, per frame. */
function installMeter() {
  const meter = { start: 0, log: [], lastChange: 0, on: false };
  globalThis.__find = meter;
  const ids = new WeakMap();
  let nextId = 1;
  const idOf = (node) => ids.get(node) ?? (ids.set(node, nextId), nextId++);
  const isOnScreen = (range) => {
    const box = range.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (!box.width || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const top = document.elementFromPoint(x, y);
    const holder = range.startContainer.parentElement;
    return Boolean(top && holder && (top.contains(holder) || holder.contains(top)));
  };
  /** The current match is in the smallest set of marks; a larger one marks the other matches. */
  const look = () => {
    const bars = [...document.querySelectorAll('[role="status"][aria-label="Find matches"]')];
    const status = bars.find((bar) => bar.getClientRects().length > 0)?.textContent ?? "";
    const marks = [...CSS.highlights.entries()]
      .filter(([name, marked]) => name.startsWith("paseo-chat-find") && marked.size > 0)
      .map(([, marked]) => [...marked])
      .sort((a, b) => a.length - b.length)[0]
      // The mark of a shorter word, typed on the way, does not count.
      ?.filter((range) => range.toString().length >= meter.length);
    const range = marks?.[0];
    return {
      status,
      sig: range ? `${idOf(range.startContainer)}:${range.startOffset}` : null,
      seen: marks?.some(isOnScreen) ?? false,
    };
  };
  const tick = () => {
    if (!meter.on) return;
    const now = performance.now();
    const next = look();
    const last = meter.log.at(-1);
    if (!last || last.status !== next.status || last.sig !== next.sig || last.seen !== next.seen) {
      meter.log.push({ t: now, ...next });
      meter.lastChange = now;
    }
    requestAnimationFrame(tick);
  };
  meter.arm = (length) => {
    Object.assign(meter, { start: 0, isFromKey: false, log: [], lastChange: performance.now(), length });
    if (!meter.on) {
      meter.on = true;
      requestAnimationFrame(tick);
    }
  };
  meter.isSettled = (quiet) => {
    const last = meter.log.at(-1);
    if (!meter.start || !last?.status || /…|\.\.\.|\+$/.test(last.status)) return false;
    if (performance.now() - Math.max(meter.lastChange, meter.start) < quiet) return false;
    return last.seen || !/\d/.test(last.status);
  };
  // The clock starts at the last key, or at the last text that came without a key.
  const startAt = (event) => (meter.start = event.timeStamp);
  addEventListener(
    "keydown",
    (event) => {
      meter.isFromKey = true;
      startAt(event);
    },
    true,
  );
  addEventListener(
    "input",
    (event) => {
      if (!meter.isFromKey) startAt(event);
      meter.isFromKey = false;
    },
    true,
  );
}

/** Runs in the page: when a reply of this chat is first in the picture. */
function installOpenMeter(agentId) {
  const watch = (start, done) => {
    const tick = () => {
      const chat = document.querySelector(`[data-testid="agent-chat-${agentId}"]`);
      const reply = [...(chat?.querySelectorAll('[data-testid="assistant-message"]') ?? [])].find((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.bottom > 60 && box.top < innerHeight - 100 && node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      });
      if (reply) done(performance.now() - start);
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  watch(0, (ms) => (globalThis.__opened = ms));
  globalThis.__watchSwitch = () =>
    addEventListener("pointerdown", (event) => watch(event.timeStamp, (ms) => (globalThis.__switched = ms)), { once: true, capture: true });
}
const browser = await chromium.launch();
const world = await seed(variants);
const urlOf = ({ workspaceId, agentId }) =>
  `http://127.0.0.1:${PORT}/h/${encodeURIComponent(world.serverId)}/workspace/${workspaceId}?open=${encodeURIComponent(`agent:${agentId}`)}`;
const samples = [];
const failures = [];
const record = (sample) => {
  samples.push(sample);
  console.log(JSON.stringify(sample));
  writeFileSync(`${OUT}/web.json`, JSON.stringify(samples));
};

async function openChat(width, theme = "dark", chat = world) {
  const context = await browser.newContext({ ...SIZES[width], colorScheme: theme });
  await context.addInitScript(installMeter);
  await context.addInitScript(
    (value) => localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme: value })),
    theme,
  );
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(urlOf(chat), { waitUntil: "commit" });
  await page.locator(`[data-testid="agent-chat-${chat.agentId}"][aria-busy="false"]`).waitFor();
  await page.getByTestId("assistant-message").filter({ visible: true }).last().waitFor();
  return page;
}
async function openFind(page, rest = 2500) {
  // What the chat still loads after it shows must not count.
  await page.waitForTimeout(rest);
  await page.keyboard.press("ControlOrMeta+f");
  await field(page).waitFor();
  await page.waitForTimeout(300);
}
const field = (page) => page.getByRole("textbox", { name: /^Find in (pane|this chat)$/ });
const settled = (page, quiet = 2500) =>
  page.waitForFunction((ms) => globalThis.__find.isSettled(ms), quiet, { polling: 50 });
const meterOf = (page) => page.evaluate(() => ({ start: __find.start, log: __find.log }));

async function search(page, word, { settle = true, atOnce = false } = {}) {
  await field(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.evaluate((length) => __find.arm(length), word.length);
  if (atOnce) await page.keyboard.insertText(word);
  else await page.keyboard.type(word, { delay: 80 });
  if (!settle) return null;
  await settled(page);
  return readSearch(await meterOf(page));
}
async function step(page, key, before) {
  await page.evaluate(() => __find.arm(1));
  await page.keyboard.press(key);
  await settled(page);
  return readStep(await meterOf(page), before);
}

/** One try, with a picture of the page when it goes wrong. */
async function attempt(tag, width, run, rest) {
  let page;
  try {
    page = await openChat(width);
    await openFind(page, rest);
    await run(page);
  } catch (error) {
    failures.push(`${tag}: ${error.message.slice(0, 300)}`);
    console.log("FAILED", failures.at(-1));
    console.log(JSON.stringify(await page?.evaluate(() => __find.log).catch(() => null)));
    await page?.screenshot({ path: `${OUT}/pictures/failed-${tag}.png` }).catch(() => {});
  }
  await page?.context().close();
}

async function sample(variant, width, host, round) {
  const place = { app: "web", variant, width, host, round };
  const tag = `${variant}-${width}-${host}-${round}`;
  await attempt(`${tag}-a`, width, async (page) => {
    for (const part of ["last", "none", "common"])
      record({ ...place, part, ...(await search(page, WORDS[part])) });
    let { status } = samples.at(-1);
    for (const [part, key] of [
      ...Array(3).fill(["next", "Enter"]),
      ...Array(3).fill(["previous", "Shift+Enter"]),
      ["wrap", "Shift+Enter"],
    ]) {
      const result = await step(page, key, status);
      status = result.status;
      record({ ...place, part, ...result });
    }
  });
  await attempt(`${tag}-b`, width, async (page) =>
    record({ ...place, part: "old", ...(await search(page, WORDS.old)) }),
  );
  // Typed letter by letter, the first letters may already have found it. Put in whole, the jump has no head start.
  await attempt(`${tag}-c`, width, async (page) =>
    record({ ...place, part: "old at once", ...(await search(page, WORDS.old, { atOnce: true })) }),
  );
}
/** The rows of the second round: the jump to the other end, soon and later, and opening the chat. */
async function round2(variant, width, host, round) {
  const place = { app: "web", variant, width, host, round };
  const tag = `${variant}-${width}-${host}-${round}`;
  for (const [part, quiet] of [
    ["wrap", 2500],
    ["wrap after 0.5 s", 500],
  ])
    await attempt(`${tag}-${part}`, width, async (page) => {
      await field(page).focus();
      await page.evaluate((length) => __find.arm(length), WORDS.common.length);
      await page.keyboard.type(WORDS.common, { delay: 80 });
      await settled(page, quiet);
      const { status } = (await meterOf(page)).log.at(-1);
      record({ ...place, part, before: status, ...(await step(page, "Shift+Enter", status)) });
    });
  const isWide = width === "1440";
  for (const kind of isWide ? ["open", "switch"] : ["open"]) {
    const context = await browser.newContext({ ...SIZES[width], colorScheme: "dark" });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      await page.addInitScript(installOpenMeter, world.agentId);
      await page.goto(urlOf(kind === "open" ? world : world.long), { waitUntil: "commit" });
      if (kind === "switch") {
        await page.locator(`[data-testid="agent-chat-${world.long.agentId}"][aria-busy="false"]`).waitFor();
        await page.waitForTimeout(3000);
        await page.evaluate(() => __watchSwitch());
        await page.getByText("The big made-up chat").filter({ visible: true }).first().click();
      }
      const name = kind === "open" ? "__opened" : "__switched";
      await page.waitForFunction((key) => globalThis[key] !== undefined, name, { polling: 50 });
      record({ ...place, part: kind, text: await page.evaluate((key) => globalThis[key], name) });
      if (round === 1) await page.screenshot({ path: `${OUT}/pictures/${kind}-${tag}.png` });
    } catch (error) {
      failures.push(`${tag}-${kind}: ${error.message.slice(0, 300)}`);
      console.log("FAILED", failures.at(-1));
      await context.pages()[0]?.screenshot({ path: `${OUT}/pictures/failed-${tag}-${kind}.png` }).catch(() => {});
    }
    await context.close();
  }
}
async function hostAlone(variant, host, round) {
  for (const word of ["old", "none", "common"])
    record({
      app: "host",
      variant,
      host,
      round,
      part: word,
      ...(await timeHost(variant, world.agentId, WORDS[word])),
    });
}

async function pictures(variant, width, theme) {
  let page = await openChat(width, theme);
  const shot = (state) =>
    page.screenshot({ path: `${OUT}/pictures/web-${width}-${theme}-${state}-${variant}.png` });
  try {
    await page.waitForTimeout(3000);
    await shot("0-chat");
    if (width === "390") {
      await page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }).click();
      await page.waitForTimeout(1000);
      await shot("1-menu");
      await page.context().close();
      page = await openChat(width, theme);
      await page.waitForTimeout(3000);
    }
    // The title opens Find on touch layouts of the new version.
    const title = page.getByTestId("workspace-header-find-in-chat").filter({ visible: true });
    if ((await title.count()) > 0) {
      await title.first().tap();
      await field(page).waitFor();
      await page.waitForTimeout(1500);
    } else await openFind(page);
    await shot("2-open");
    await search(page, WORDS.common, { settle: false });
    await page.waitForTimeout(250);
    await shot("3-quarter-second-after-typing");
    await settled(page);
    await shot("4-first");
    await step(page, "Enter", "");
    await shot("5-next");
    await search(page, WORDS.none);
    await shot("6-none");
    await search(page, WORDS.accented);
    await shot("7-accented");
    await search(page, WORDS.plain);
    await shot("8-plain-letters");
    await search(page, WORDS.old);
    await shot("9-old");
  } catch (error) {
    failures.push(`pictures ${variant} ${width} ${theme}: ${error.message.slice(0, 300)}`);
    console.log("FAILED", failures.at(-1));
    await shot("failed").catch(() => {});
  }
  await page.context().close();
  page = await openChat(width, theme, world.long);
  await page.waitForTimeout(3000);
  await shot("long-title");
  await page.context().close();
}

/** The app of one version on the host of the other. */
async function mixed(app, host, round) {
  const variant = `${app} app, ${host} host`;
  console.log(`== round ${round} ${variant}`);
  await startHost(host, { app });
  await waitForIndex(host);
  await sample(variant, "1440", "quiet", round);
  await stopHost();
}

if (process.env.MODE === "final") {
  const [variant] = variants;
  await startHost(variant);
  await waitForIndex(variant);
  for (const width of widths) for (const theme of ["dark", "light"]) await pictures(variant, width, theme);
  await stopHost();
} else if (process.env.MODE === "round2")
  for (let round = 1; round <= rounds; round += 1)
    // The other one first in every second round.
    for (const variant of round % 2 ? variants : variants.toReversed()) {
      await startHost(variant);
      await waitForIndex(variant);
      for (const width of widths) await round2(variant, width, "quiet", round);
      await startLoad(variant, world.agentId);
      for (const width of widths) await round2(variant, width, "busy", round);
      await stopLoad();
      await stopHost();
    }
else for (let round = 1; round <= rounds; round += 1) {
  for (const variant of variants) {
    console.log(`== round ${round} ${variant}`);
    await startHost(variant);
    console.log("index ready after ms", Math.round(await waitForIndex(variant)));
    if (isFull) await hostAlone(variant, "quiet", round);
    for (const width of widths) await sample(variant, width, "quiet", round);
    await startLoad(variant, world.agentId);
    if (isFull) await hostAlone(variant, "busy", round);
    for (const width of widths) await sample(variant, width, "busy", round);
    await stopLoad();
    if (round === 1)
      for (const width of widths)
        for (const theme of ["dark", "light"]) await pictures(variant, width, theme);
    await stopHost();
    if (!isFull) continue;
    // Right after a start, with no index on disk: the search goes out as soon as the chat shows.
    await startHost(variant, { emptyIndex: true });
    const place = { app: "web", variant, width: "1440", host: "just started", round };
    await attempt(
      `${variant}-fresh-${round}`,
      "1440",
      async (page) => record({ ...place, part: "common", ...(await search(page, WORDS.common)) }),
      0,
    );
    await stopHost();
    await startHost(variant, { emptyIndex: true });
    await hostAlone(variant, "just started", round);
    await stopHost();
  }
  if (isFull && variants.length === 2) {
    const [base, changed] = variants;
    await mixed(base, changed, round);
    await mixed(changed, base, round);
  }
}
await browser.close();
writeFileSync(`${OUT}/web-failures.json`, JSON.stringify(failures, null, 1));
console.log("failures:", failures);
process.exit(0);
