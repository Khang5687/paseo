// android.mjs <variant>...: Find in the Android app on the emulator, with real taps and typing and the keyboard up.
// Samples to /tmp/out/android.json.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";
import {
  OUT,
  placeOfWord,
  seed,
  startHost,
  startLoad,
  stopHost,
  stopLoad,
  waitForIndex,
} from "./host.mjs";
import { isBusy, readSearch, readStep } from "./read.mjs";
import { clockNow, passedSince, startWire, WIRE_PORT } from "./wire.mjs";
import { OLD_WORDS, PORT, WORDS } from "./words.mjs";

const variants = process.argv.slice(2);
const rounds = Number(process.env.ROUNDS ?? 5);
const busyRounds = Number(process.env.BUSY_ROUNDS || rounds);
const APP = "sh.paseo.debug";
mkdirSync(`${OUT}/pictures`, { recursive: true });
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);
const picture = (name) =>
  writeFileSync(
    `${OUT}/pictures/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
let nextId = 1;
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
const ask = (name, args) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    answers.set(id, { resolve, reject });
    phone.send(JSON.stringify({ id, name, args }));
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 60_000);
  });
async function until(what, test, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    const value = await test();
    if (value) return value;
  }
  throw new Error(`waited ${seconds} s for ${what}`);
}

const world = await seed(variants);
const { serverId, agentId } = world;
let dp = 1;
/** Fewer pixels for the timed runs: this machine draws them without a graphics chip. */
async function resize(size, density) {
  shell(`wm size ${size}`);
  shell(`wm density ${density}`);
  dp = density / 160;
  await sleep(2000);
}
const keyboardIsUp = () => /mInputShown=true/.test(shell("dumpsys input_method"));
async function tap(target) {
  const [box] = await until(JSON.stringify(target), async () => {
    const boxes = await ask("boxes", target);
    return boxes.length > 0 && boxes;
  }, 20);
  const [x, y, width, height] = box;
  shell(`input tap ${Math.round((x + width / 2) * dp)} ${Math.round((y + height / 2) * dp)}`);
}
/** The label of the find field on screen; newer versions say "chat". */
async function fieldShown() {
  for (const label of ["Find in this chat", "Find in pane"])
    if ((await ask("boxes", { label })).length > 0) return label;
  return null;
}

const known = new Set();
async function openChat(variant, chat = world) {
  shell(`am force-stop ${APP}`);
  await sleep(1000);
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", `tcp:${PORT}`, `tcp:${process.env.MODE?.startsWith("probe") ? WIRE_PORT : PORT}`);
  const hello = new Promise((resolve) => (onHello = resolve));
  shell("cmd statusbar collapse");
  shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello, sleep(90_000)]))) throw new Error("the app never said hello");
  await sleep(5000);
  if (!known.has(variant)) {
    await ask("addHost", { serverId, endpoint: `localhost:${PORT}` });
    known.add(variant);
    await sleep(6000);
  }
  await ask("go", { serverId, workspaceId: chat.workspaceId });
  await until("the chat", () => ask("isChatShown", { agentId: chat.agentId }), 90);
  await sleep(4000);
}
async function openFind() {
  // The title opens Find in the new version.
  if ((await ask("boxes", { testID: "workspace-header-find-in-chat" })).length > 0)
    await tap({ testID: "workspace-header-find-in-chat" });
  else await openFindFromMenu();
  await until("the find field", fieldShown, 20);
  await until("the keyboard", keyboardIsUp, 15).catch(() => console.log("no keyboard"));
  await sleep(1000);
}
async function openFindFromMenu() {
  await tap({ testID: "workspace-header-menu-trigger" });
  await sleep(1500);
  const rows = await ask("boxes", { testID: "workspace-header-find" });
  if (rows.length > 0) await tap({ testID: "workspace-header-find" });
  else {
    shell("input keyevent 4");
    await sleep(1000);
    await ask("openFind", { serverId, agentId });
  }
}

/** Waits until the bar's words and the mark stay the same, then reads what happened. */
async function settled(seconds = 180) {
  return until(
    "the find bar to settle",
    async () => {
      const seen = await ask("read");
      const status = seen.log.at(-1)?.status;
      return seen.start && status && !isBusy(status) && seen.quiet > 2500 && seen;
    },
    seconds,
  );
}
async function search(word, { settle = true } = {}) {
  // Ctrl+A, then the word over it.
  shell("input keycombination 113 29");
  await ask("arm", { word });
  shell(`input text ${word}`);
  if (!settle) return null;
  const { startLast, log } = await settled();
  console.log(word, startLast, JSON.stringify(log));
  return { ...readSearch({ start: startLast, log }), path: pathOf(log, startLast) };
}
/** Where the mark was over time: ms after the last letter, dp from the top, on screen or not, what the bar said. */
const pathOf = (log, start) =>
  log.map(({ t, y, sig, seen, status }) => [Math.round(t - start), sig && y, seen, status]);
/** Puts the keyboard away with Back. ms until the mark is in the visible area; 0 when it was there all along. */
async function hideKeyboard() {
  const before = (await ask("read")).log.at(-1);
  const start = await ask("now");
  shell("input keyevent 4");
  await sleep(3000);
  if (!(await fieldShown())) throw new Error("Back closed the find bar");
  const { log } = await ask("read");
  if (!log.at(-1).seen) return null;
  return before.seen ? 0 : log[log.findLastIndex(({ seen }) => !seen) + 1].t - start;
}
async function step(label, before) {
  await ask("arm", { word: WORDS.common });
  await tap({ label });
  const { start, log } = await settled();
  return readStep({ start, log }, before);
}

const samples = [];
const failures = [];
const record = (sample) => {
  samples.push(sample);
  console.log(JSON.stringify(sample));
  writeFileSync(`${OUT}/android.json`, JSON.stringify(samples));
};
async function attempt(tag, variant, run) {
  try {
    await openChat(variant);
    await openFind();
    await run();
  } catch (error) {
    failures.push(`${tag}: ${error.message.slice(0, 300)}`);
    console.log("FAILED", failures.at(-1));
    console.log(JSON.stringify(await ask("read").catch(() => null)));
    picture(`failed-${tag}`);
  }
}
async function sample(variant, host, round) {
  const place = { app: "android", variant, host, round };
  const tag = `${variant}-${host}-${round}`;
  await attempt(`${tag}-a`, variant, async () => {
    for (const part of ["last", "none", "common"])
      record({ ...place, part, ...(await search(WORDS[part])) });
    let { status } = samples.at(-1);
    // Main's first press of an arrow only puts the keyboard away, so it goes away first, for both.
    record({ ...place, part: "common, keyboard away", seen: await hideKeyboard() });
    for (const [part, label] of [
      ...Array(3).fill(["next", "Next match"]),
      ...Array(3).fill(["previous", "Previous match"]),
      ["wrap", "Previous match"],
    ]) {
      const result = await step(label, status);
      status = result.status;
      record({ ...place, part, ...result });
    }
  });
  await attempt(`${tag}-b`, variant, async () => {
    record({ ...place, part: "old", ...(await search(WORDS.old)) });
    record({ ...place, part: "old, keyboard away", seen: await hideKeyboard() });
  });
}

/** A finger on the keyboard's own Search key, bottom right, at the size of the pictures. */
const pressSearchKey = () => shell("input tap 1018 2157");

async function pictures(variant, theme) {
  shell(`cmd uimode night ${theme === "dark" ? "yes" : "no"}`);
  const shot = (state) => picture(`android-${theme}-${state}-${variant}`);
  for (const [state, chat] of [
    ["0-chat", world],
    ["long-title", world.long],
  ]) {
    await openChat(variant, chat).catch((error) => failures.push(`${state}: ${error.message}`));
    shot(state);
  }
  await attempt(`pictures-${variant}-${theme}`, variant, async () => {
    shot("1-open");
    await search(WORDS.common, { settle: false });
    shot("2-just-typed");
    await settled();
    shot("3-first-keyboard-up");
    pressSearchKey();
    await sleep(4000);
    shot("4-after-the-search-key");
    if (keyboardIsUp()) shell("input keyevent 4");
    await sleep(2000);
    shot("5-keyboard-away");
    await tap({ label: "Next match" });
    await sleep(4000);
    shot("6-next");
    await tap({ label: await fieldShown() });
    await sleep(2500);
    await search(WORDS.none);
    shot("7-none");
    await search(WORDS.plain);
    shot("8-plain-letters");
    await search(WORDS.old);
    shot("9-old");
  });
}

const checked = [];
/** Longer walks with the keyboard up. What happened goes to checks.json, with a picture of each state. */
async function checks(variant) {
  shell("cmd uimode night yes");
  const shot = (state) => picture(`check-${state}-${variant}`);
  const note = async (check, state, more = {}) => {
    const last = (await ask("read").catch(() => null))?.log.at(-1);
    checked.push({ variant, check, state, keyboard: keyboardIsUp(), last, ...more });
    console.log("CHECK", JSON.stringify(checked.at(-1)));
    writeFileSync(`${OUT}/checks.json`, JSON.stringify(checked, null, 1));
    shot(`${check}-${state}`);
  };
  const close = async () => {
    await tap({ label: "Close Find" });
    await sleep(3000);
  };
  /** How far each text that is still there moved, in dp. */
  const moved = (before, after) => {
    const now = new Map(after);
    return before.filter(([words]) => now.has(words)).map(([words, y]) => [words, now.get(words) - y]);
  };
  const walks = {
    "1-from-the-end": async () => {
      await openFind();
      const { first, said, status } = await search(WORDS.common);
      await note("1-from-the-end", "typed", { first, said, status });
    },
    "2-oldest": async () => {
      await openFind();
      await search(WORDS.common);
      const result = await step("Previous match", "1 of 2001");
      await sleep(3000);
      const before = await ask("texts");
      await note("2-oldest", "stepped", result);
      await close();
      await note("2-oldest", "closed", { moved: moved(before, await ask("texts")) });
    },
    "2b-oldest-keyboard-away": async () => {
      await openFind();
      await search(WORDS.common);
      if (keyboardIsUp()) shell("input keyevent 4");
      await sleep(2000);
      const result = await step("Previous match", "1 of 2001");
      await sleep(3000);
      const before = await ask("texts");
      await note("2b-oldest-keyboard-away", "stepped", result);
      await close();
      await note("2b-oldest-keyboard-away", "closed", { moved: moved(before, await ask("texts")) });
    },
    "3-open-and-close": async () => {
      const before = await ask("texts");
      await note("3-open-and-close", "before");
      await openFind();
      await note("3-open-and-close", "open", { moved: moved(before, await ask("texts")) });
      await close();
      await note("3-open-and-close", "closed", { moved: moved(before, await ask("texts")) });
    },
    "4-open-again": async () => {
      await openFind();
      await search(WORDS.common);
      await note("4-open-again", "typed");
      await close();
      await note("4-open-again", "closed");
      await openFind();
      await sleep(3000);
      await note("4-open-again", "opened-again");
    },
    "5-long-reply": async () => {
      await openFind();
      const { status } = await search(WORDS.deep);
      await sleep(3000);
      await note("5-long-reply", "typed", { status });
    },
    "7-search-key": async () => {
      await openFind();
      await search(WORDS.common);
      for (const press of [1, 2, 3]) {
        pressSearchKey();
        await sleep(4000);
        await note("7-search-key", `press-${press}`);
      }
      shell("input keyevent 66");
      await sleep(4000);
      await note("7-search-key", "enter-of-a-real-keyboard");
    },
    "6-five-presses": async () => {
      await openFind();
      await search(WORDS.common);
      const [[x, y, width, height]] = await ask("boxes", { label: "Next match" });
      const press = `input tap ${Math.round((x + width / 2) * dp)} ${Math.round((y + height / 2) * dp)}`;
      await ask("arm", { word: WORDS.common });
      shell(Array(5).fill(press).join("; "));
      const { start, startLast, log } = await settled();
      const ms = (at) => Math.round(at - start);
      await note("6-five-presses", "pressed", {
        pressesTook: ms(startLast),
        seen: log.map(({ t, status, seen }) => [ms(t), status, seen]),
      });
    },
  };
  for (const [name, walk] of Object.entries(walks)) {
    try {
      await openChat(variant);
      await walk();
    } catch (error) {
      failures.push(`check ${name} ${variant}: ${error.message.slice(0, 300)}`);
      console.log("FAILED", failures.at(-1));
      shot(`${name}-failed`);
    }
  }
}

/** Old words only. The app starts anew for each, so their pages are never loaded. Any miss makes the run red. */
async function oldWords(variant, host) {
  for (let round = 1; round <= rounds; round += 1) {
    for (const { word, at, reply } of OLD_WORDS) {
      const tag = `old-${variant}-${host}-${round}-${word}`;
      const before = failures.length;
      await attempt(tag, variant, async () => {
        if (!keyboardIsUp()) throw new Error("no keyboard");
        // It returns when nothing, the mark's place included, has changed for 2.5 s.
        const { path, ...result } = await search(word);
        record({ app: "android", variant, host, round, part: "old", word, at, reply, ...result, path });
        picture(tag);
        const [, y, seen, status] = path.at(-1);
        if (result.first === null || !seen || status !== "1 of 1")
          failures.push(`${tag}: ended at y ${y}, on screen: ${seen}, "${status}"`);
      });
      console.log(failures.length > before ? "MISS" : "ok", tag);
    }
  }
}
const stills = [];
/**
 * What the reader does right after a match has landed must stay as he left it. Each walk lands on an old word, acts
 * within a second, then looks where a text is until 5 s later.
 */
async function stayPut(variant) {
  const seq = await placeOfWord(variant, agentId, "hollowspire");
  const land = async (word) => {
    shell("input keycombination 113 29");
    await ask("arm", { word });
    shell(`input text ${word}`);
    await until(
      "the landing",
      async () => {
        const last = (await ask("read")).log.at(-1);
        return last?.seen && last.status.startsWith("1 of 1");
      },
      30,
    );
    return ask("now");
  };
  const placeIn = (texts, words) => texts.find(([text]) => text.includes(words))?.[1] ?? null;
  const follow = async (words) => {
    const seen = [];
    for (const start = Date.now(); Date.now() - start < 5000; await sleep(250)) {
      const y = placeIn(await ask("texts"), words);
      seen.push([Date.now() - start, y]);
    }
    return seen;
  };
  const steady = (seen, from) => {
    const late = seen.filter(([ms]) => ms >= from).map(([, y]) => y);
    return !late.includes(null) && Math.max(...late) - Math.min(...late) <= 3;
  };
  const finish = (name, waited, seen, isGood) => {
    stills.push({ variant, name, waited, seen, isGood });
    console.log("STILL", JSON.stringify(stills.at(-1)));
    writeFileSync(`${OUT}/stills.json`, JSON.stringify(stills, null, 1));
    picture(`still-${name}-${variant}`);
    if (!isGood) failures.push(`still ${name} ${variant}: ${JSON.stringify(seen)}`);
  };
  const run = (name, walk) => attempt(`still-${name}-${variant}`, variant, () => walk(name));
  await run("arrow-to-the-end", async (name) => {
    const landed = await land("glimmerquay");
    await ask("press", { testID: "scroll-to-bottom-button" });
    const waited = (await ask("now")) - landed;
    const seen = await follow("marzipanel");
    finish(name, waited, seen, steady(seen, 2500));
  });
  // Without a landing before it, to know what the jump does by itself.
  for (const [name, word] of [
    ["jump-alone", null],
    ["jump-right-after-a-landing", "ferrowick"],
  ])
    await run(name, async () => {
      const landed = word ? await land(word) : await ask("now");
      await ask("jump", { seq });
      const waited = (await ask("now")) - landed;
      const seen = await follow("hollowspire");
      const end = seen.at(-1)[1];
      finish(name, waited, seen, steady(seen, 2500) && end >= 60 && end <= 700);
      console.log("on screen", JSON.stringify(await ask("texts")));
    });
  // The folded work under the reader's message, and the one above the last reply.
  for (const word of ["hollowspire", "brontalux"])
    await run(`open-a-folded-block-${word}`, async (name) => {
      const landed = await land(word);
      // Clear of the header, and at rest.
      const find = async () =>
        (await ask("texts")).find(([text, y]) => /^\d+ messages, ran/.test(text) && y >= 125 && y <= 340);
      let block;
      await until("the folded block to rest", async () => {
        const last = block;
        block = await find();
        return block && last?.[1] === block[1];
      }, 10);
      const [text, y] = block;
      shell(`input tap ${Math.round(120 * dp)} ${Math.round((y + 8) * dp)}`);
      const waited = (await ask("now")) - landed;
      const seen = await follow(text);
      const isGood = steady(seen, 0) && Math.abs(seen[0][1] - y) <= 3;
      finish(name, waited, [["before", y], ...seen], isGood);
    });
}
/** Puts a word in with one paste, so nothing is found on the way to it. */
async function paste(word, rest = 3000) {
  await ask("clip", { text: word });
  // Android shows what was copied for a few seconds.
  await sleep(rest);
  shell("input keycombination 113 29");
  await ask("arm", { word });
  shell("input keyevent 279");
}
async function pasted(word) {
  await paste(word);
  const { startLast, log } = await settled();
  return { ...readSearch({ start: startLast, log }), path: pathOf(log, startLast) };
}
const closes = [];
/** Closes find at the oldest match with the keyboard up, and notes where a text is all the time. */
async function closeAtTheOldest(tag) {
  const { status } = await search(WORDS.common);
  await step("Previous match", status);
  await sleep(3000);
  const words = await ask("follow");
  await sleep(500);
  const wasUp = keyboardIsUp();
  const start = await ask("now");
  await tap({ label: "Close Find" });
  await sleep(4000);
  const path = (await ask("followed")).map(([at, y]) => [Math.round(at - start), y]);
  closes.push({ tag, wasUp, words: words.slice(0, 40), path });
  console.log("CLOSE", JSON.stringify(closes.at(-1)));
  writeFileSync(`${OUT}/closes.json`, JSON.stringify(closes));
}
/** One try of the second round's rows. */
async function round2Sample(variant, host, round) {
  const place = { app: "android", variant, host, round };
  const tag = `${variant}-${host}-${round}`;
  for (const [part, word] of [
    ["near", WORDS.near],
    ["old", WORDS.old],
    ["middle", WORDS.middle],
  ]) {
    if (part !== "old")
      await attempt(`${tag}-${part}`, variant, async () => record({ ...place, part, ...(await search(word)) }));
    await attempt(`${tag}-${part}-at-once`, variant, async () =>
      record({ ...place, part: `${part} at once`, ...(await pasted(word)) }),
    );
  }
  await sample(variant, host, round);
  try {
    await openChat(variant, world.long);
    await sleep(3000);
    record({ ...place, part: "switch", text: await ask("goTimed", { serverId, workspaceId: world.workspaceId, agentId }) });
  } catch (error) {
    failures.push(`${tag}-switch: ${error.message.slice(0, 300)}`);
    console.log("FAILED", failures.at(-1));
  }
}
/** Landings and closes on film, to count what the eye sees. The films cost time, so nothing here is timed. */
async function round2Films(variant, round) {
  mkdirSync(`${OUT}/films`, { recursive: true });
  for (const [name, word] of [
    ["near", WORDS.near],
    ["old", WORDS.old],
    ["middle", WORDS.middle],
  ])
    for (const how of ["letters", "whole"]) {
      const tag = `land-${name}-${how}-${variant}-${round}`;
      await attempt(tag, variant, async () => {
        if (how === "whole") {
          await ask("clip", { text: word });
          await sleep(8000);
        }
        await film(tag, async () => {
          await ask("arm", { word });
          shell(how === "whole" ? "input keyevent 279" : `input text ${word}`);
          await settled();
        });
      });
    }
  await attempt(`close-${variant}-${round}`, variant, () =>
    film(`close-${variant}-${round}`, () => closeAtTheOldest(`film ${variant} ${round}`)),
  );
}
async function round2Pictures(variant) {
  for (const theme of ["dark", "light"]) {
    shell(`cmd uimode night ${theme === "dark" ? "yes" : "no"}`);
    await attempt(`marks-${variant}-${theme}`, variant, async () => {
      for (const [name, word] of [
        ["in-a-reply", WORDS.plainText],
        ["on-bold", WORDS.bold],
        ["on-a-link", WORDS.link],
        ["in-his-bubble", WORDS.near],
        ["common", WORDS.common],
      ]) {
        await search(word);
        picture(`mark-${theme}-${name}-${variant}`);
      }
    });
  }
  shell("cmd uimode night yes");
}
async function round2() {
  const start = async (variant) => {
    adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
    if (known.size > 0) known.add(variant);
    await startHost(variant);
    await waitForIndex(variant);
  };
  for (let round = 1; round <= rounds; round += 1)
    for (const variant of variants) {
      console.log(`== round ${round} ${variant}`);
      await resize("540x1200", 210);
      await start(variant);
      await round2Sample(variant, "quiet", round);
      if (round <= busyRounds) {
        await startLoad(variant, agentId);
        await round2Sample(variant, "busy", round);
        await stopLoad();
      }
      if (round <= 3) await round2Films(variant, round);
      await resize("1080x2376", 443);
      if (round === 1) await round2Pictures(variant);
      await attempt(`close-log-${variant}-${round}`, variant, () => closeAtTheOldest(`log ${variant} ${round}`));
      await stopHost();
    }
}
/** Where the mark is: the box of the most common orange or brown dot in the part of the chat that can be seen. */
function findMark() {
  const raw = execFileSync("adb", ["exec-out", "screencap"], { maxBuffer: 1 << 26 });
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const dots = raw.subarray(raw.length - width * height * 4);
  const top = Math.round(height * 0.13);
  const bottom = Math.round(height * 0.42);
  const seen = new Map();
  for (let i = top * width * 4; i < bottom * width * 4; i += 4) {
    const [r, g, b] = [dots[i], dots[i + 1], dots[i + 2]];
    if (r - b < 25 || r <= g || g <= b) continue;
    const color = (r << 16) | (g << 8) | b;
    seen.set(color, (seen.get(color) ?? 0) + 1);
  }
  const [color, count] = [...seen].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (count < 300) return null;
  const box = [width, height, 0, 0];
  for (let y = top; y < bottom; y += 1)
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (((dots[i] << 16) | (dots[i + 1] << 8) | dots[i + 2]) !== color) continue;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  return { color: [color >> 16, (color >> 8) & 255, color & 255], count, box };
}
const taps = [];
/** A finger on the marked word of a link. Android says which address it was asked to open. */
async function tapMark(variant, kind, word) {
  await attempt(`tap-${kind}-${variant}`, variant, async () => {
    await search(word);
    const mark = findMark();
    if (!mark) {
      taps.push({ variant, kind, mark });
      return;
    }
    const [x0, y0, x1, y1] = mark.box;
    adb("logcat", "-c");
    shell(`input tap ${Math.round((x0 + x1) / 2)} ${Math.round((y0 + y1) / 2)}`);
    await sleep(5000);
    const started = adb("logcat", "-d").split("\n").filter((line) => /START u0/.test(line)).map((line) => line.slice(0, 300));
    const front = shell("dumpsys activity activities").split("\n").find((line) => /topResumedActivity/.test(line))?.trim();
    taps.push({ variant, kind, mark, started, front });
    picture(`tap-${kind}-${variant}`);
  });
  console.log("TAP", JSON.stringify(taps.at(-1)));
  writeFileSync(`${OUT}/taps.json`, JSON.stringify(taps, null, 1));
}
async function finalPictures(variant) {
  for (const theme of ["dark", "light"]) {
    shell(`cmd uimode night ${theme === "dark" ? "yes" : "no"}`);
    await attempt(`marks-${variant}-${theme}`, variant, async () => {
      for (const [name, word] of [
        ["plain", WORDS.plainText],
        ["bubble", WORDS.near],
        ["bold", WORDS.bold],
        ["link", WORDS.link],
        ["url", WORDS.url],
        ["path", WORDS.path],
        ["code", WORDS.code],
        ["inbold", WORDS.inBold],
        ["signs", WORDS.signs],
        ["star", "*"],
        ["bracket", "["],
      ]) {
        const { status } = await search(word === "*" || word === "[" ? `'${word}'` : word);
        picture(`mark-${theme}-${name}-${variant}`);
        console.log("MARK", variant, theme, name, status, JSON.stringify(findMark()));
        if (["signs", "star", "bracket"].includes(name)) {
          shell("uiautomator dump /sdcard/ui.xml");
          const xml = shell("cat /sdcard/ui.xml");
          const said = [...xml.matchAll(/(?:text|content-desc)="([^"]*)"/g)].map(([, words]) => words);
          console.log("WORDS", variant, theme, name, JSON.stringify(said.filter((words) => words.length > 25)));
        }
      }
    });
  }
  shell("cmd uimode night yes");
  await tapMark(variant, "link", WORDS.link);
  await tapMark(variant, "url", WORDS.url);
}
/** Find closed below the oldest match, which had put room above the chat; then up to the start with a finger. */
async function closeFurtherDown(tag) {
  const { status } = await search(WORDS.common);
  await step("Previous match", status);
  await sleep(2000);
  for (let press = 0; press < 3; press += 1) {
    await tap({ label: "Previous match" });
    await sleep(2500);
  }
  const words = await ask("follow");
  await sleep(500);
  const start = await ask("now");
  await tap({ label: "Close Find" });
  await sleep(4000);
  const path = (await ask("followed")).map(([at, y]) => [Math.round(at - start), y]);
  closes.push({ tag, words: words.slice(0, 40), path });
  console.log("CLOSE", JSON.stringify(closes.at(-1)));
  writeFileSync(`${OUT}/closes.json`, JSON.stringify(closes));
  for (let swipe = 0; swipe < 6; swipe += 1) {
    shell("input swipe 270 450 270 900 250");
    await sleep(1500);
  }
}
async function final() {
  mkdirSync(`${OUT}/films`, { recursive: true });
  const start = async (variant) => {
    adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
    if (known.size > 0) known.add(variant);
    await startHost(variant);
    await waitForIndex(variant);
    shell("cmd uimode night yes");
  };
  for (let round = 1; round <= rounds; round += 1)
    // The other one first in every second round.
    for (const variant of round % 2 ? variants : variants.toReversed()) {
      console.log(`== round ${round} ${variant}`);
      await resize("540x1200", 210);
      await start(variant);
      for (const [name, word] of [
        ["near", WORDS.near],
        ["old", WORDS.old],
        ["middle", WORDS.middle],
      ]) {
        const tag = `land-${name}-letters-${variant}-${round}`;
        await attempt(tag, variant, () =>
          film(tag, async () => {
            await ask("arm", { word });
            shell(`input text ${word}`);
            const { startLast, log } = await settled();
            const result = readSearch({ start: startLast, log });
            record({ app: "android", variant, host: "on film", round, part: name, ...result });
            if (!log.at(-1).seen) failures.push(`${tag}: not on the screen at the end`);
          }),
        );
      }
      for (const [name, close] of [
        ["close", closeAtTheOldest],
        ["closelow", closeFurtherDown],
      ])
        await attempt(`${name}-${variant}-${round}`, variant, () =>
          film(`${name}-${variant}-${round}`, () => close(`${name} ${variant} ${round}`)),
        );
      for (let again = 0; again < 2; again += 1)
        try {
          await openChat(variant, world.long);
          await sleep(3000);
          const text = await ask("goTimed", { serverId, workspaceId: world.workspaceId, agentId });
          record({ app: "android", variant, host: "quiet", round, part: "switch", text });
        } catch (error) {
          failures.push(`switch-${variant}-${round}: ${error.message.slice(0, 300)}`);
        }
      if (round === 1) {
        await resize("1080x2376", 443);
        await finalPictures(variant);
      }
      await stopHost();
    }
}
async function short() {
  for (const variant of variants) {
    await resize("1080x2376", 443);
    adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
    if (known.size > 0) known.add(variant);
    await startHost(variant);
    await waitForIndex(variant);
    shell("cmd uimode night yes");
    await oldWords(variant, "quiet");
    await stayPut(variant);
    shell("cmd uimode night no");
    for (const word of [WORDS.common, "brontalux", "hollowspire"])
      await attempt(`light-${word}-${variant}`, variant, async () => {
        await search(word);
        picture(`light-${word}-${variant}`);
      });
    await stopHost();
  }
}
/** Where the time goes. Each search is one line of probe.jsonl; pieces.py reads it. */
async function probe(variant) {
  const isB = process.env.MODE === "probe-b";
  const save = (line) => {
    appendFileSync(`${OUT}/probe.jsonl`, `${JSON.stringify({ variant, ...line })}\n`);
    console.log("PROBED", line.part, line.name, line.host, line.round, line.probed?.spans.length);
  };
  /** The phone's clock against this one: the quickest of some questions, and how far off it may be. */
  const clock = async () => {
    let best = null;
    for (let i = 0; i < 12; i += 1) {
      const before = clockNow();
      const phoneNow = await ask("now");
      const trip = clockNow() - before;
      if (!best || trip < best.trip) best = { trip, offset: before + trip / 2 - phoneNow };
    }
    return best;
  };
  const type = {
    letters: (word) => shell(`input text ${word}`),
    slowly: (word) => shell([...word].map((letter) => `input text ${letter}`).join("; sleep 0.1; ")),
    whole: async (word) => {
      await ask("clip", { text: word });
      await sleep(3000);
      return () => shell("input keyevent 279");
    },
  };
  const probeSearch = async (name, word, how, host, round, withMeter = false) => {
    shell("input keycombination 113 29");
    const ready = how === "whole" ? await type.whole(word) : () => type[how](word);
    if (how === "whole") shell("input keycombination 113 29");
    await sleep(500);
    const missing = await ask("probe", { withMeter, wantsWho: isB });
    if (missing.length > 0) throw new Error(`not wrapped: ${missing}`);
    if (withMeter) await ask("arm", { word });
    const before = await clock();
    const from = clockNow();
    ready();
    await sleep(2500);
    for (const end = Date.now() + 60_000; (await ask("isFound")) !== word; await sleep(1000))
      if (Date.now() > end) throw new Error(`${name}: never found`);
    const probed = await ask("probed");
    const path = withMeter ? (await ask("read")).log : null;
    save({ part: "A", name, word, how, host, round, withMeter, before, after: await clock(), probed, wire: passedSince(from), path });
  };
  const tries = async (host) => {
    for (let round = 1; round <= rounds; round += 1) {
      await attempt(`probe-${host}-${round}-old`, variant, () => probeSearch("old", WORDS.old, "letters", host, round));
      await attempt(`probe-${host}-${round}-old-whole`, variant, () => probeSearch("old whole", WORDS.old, "whole", host, round));
      await attempt(`probe-${host}-${round}-old-slowly`, variant, () => probeSearch("old slowly", WORDS.old, "slowly", host, round));
      await attempt(`probe-${host}-${round}-rest`, variant, async () => {
        await probeSearch("none", WORDS.none, "letters", host, round);
        await probeSearch("common", WORDS.common, "letters", host, round);
      });
      if (round <= 2)
        await attempt(`probe-${host}-${round}-old-meter`, variant, () => probeSearch("old with meter", WORDS.old, "letters", host, round, true));
    }
  };
  await resize("540x1200", 210);
  if (process.env.MODE === "probe-cold") {
    // Each word far from the one before it, since the app may open where it was left. Put in whole, so no earlier letter
    // brings the page. Every other round has the meter, which says when the mark is on the screen but costs time.
    const order = ["jasperlune", "hollowspire", "brontalux", "glimmerquay", "kestrelmoor", "ferrowick", "cindervane", "dovetarnish"];
    for (let round = 1; round <= rounds; round += 1)
      for (const word of order)
        await attempt(`cold-${variant}-${round}-${word}`, variant, () =>
          probeSearch("cold", word, "whole", "quiet", round, round % 2 === 1),
        );
    return;
  }
  if (isB) {
    for (const host of ["quiet", "busy"]) {
      if (host === "busy") await startLoad(variant, agentId);
      for (let round = 1; round <= 4; round += 1)
        for (const [name, word, how] of [
          ["old", WORDS.old, "letters"],
          ["old whole", WORDS.old, "whole"],
          ["common", WORDS.common, "letters"],
        ])
          await attempt(`who-${host}-${round}-${name}`, variant, () => probeSearch(name, word, how, host, round));
    }
    await stopLoad();
  } else {
    await tries("quiet");
    await startLoad(variant, agentId);
    await tries("busy");
    await stopLoad();
  }
  if (process.env.MODE === "probe-a") return;

  const landings = async (size) => {
    for (let round = 1; round <= rounds; round += 1)
    for (const [name, word] of [
      ["last", WORDS.last],
      ["old", WORDS.old],
      ["old middle", "ferrowick"],
    ])
      await attempt(`moves-${round}-${name}`, variant, async () => {
        shell("input keycombination 113 29");
        await ask("probe", { withMeter: true });
        await ask("arm", { word });
        shell(`input text ${word}`);
        const { startLast, log } = await settled();
        save({ part: "B", name: `${name}${size}`, word, round, startLast, path: log, probed: await ask("probed") });
        picture(`moves${size}-${round}-${word}-${variant}`);
      });
  };
  if (isB) await landings(" 540");
  await resize("1080x2376", 443);
  await landings("");

  const closeAtTheOldest = async (name, round) => {
    const { status } = await search(WORDS.common);
    await step("Previous match", status);
    await sleep(3000);
    await ask("probe", { withMeter: false });
    await ask("follow");
    await sleep(500);
    const start = await ask("now");
    await tap({ label: "Close Find" });
    await sleep(4000);
    const path = await ask("followed");
    save({ part: "C", name, round, start, path, probed: await ask("probed") });
  };
  for (let round = 1; round <= rounds; round += 1)
    await attempt(`close-${round}`, variant, () => closeAtTheOldest("close", round));
  await resize("540x1200", 210);
  mkdirSync(`${OUT}/films`, { recursive: true });
  for (const round of [1, 2])
    await attempt(`close-film-${round}`, variant, () =>
      film(`close-${variant}-${round}`, () => closeAtTheOldest("close on film", round)),
    );
}
async function onlyProbe() {
  startWire();
  for (const variant of variants) {
    adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
    if (known.size > 0) known.add(variant);
    await startHost(variant);
    await waitForIndex(variant);
    shell("cmd uimode night yes");
    await probe(variant);
    await stopHost();
  }
}
/** `run` for each version in turn, with the order turned round every time, so a slow stretch hits all. */
async function inTurn(run) {
  await resize("540x1200", 210);
  for (let round = 1; round <= rounds; round += 1)
    for (const variant of round % 2 ? variants : variants.toReversed()) {
      adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
      if (known.size > 0) known.add(variant);
      await startHost(variant);
      await waitForIndex(variant);
      await run(variant, round);
      await stopHost();
    }
}
// Each far from the one before it, since the app may open where it was left.
const FAR_APART = ["jasperlune", "hollowspire", "brontalux", "glimmerquay", "kestrelmoor", "ferrowick", "cindervane", "dovetarnish"];
/** Old words put in whole, so no earlier letter brings the page. */
const onlyCold = () =>
  inTurn(async (variant, round) => {
    for (const word of FAR_APART)
      await attempt(`cold-${variant}-${round}-${word}`, variant, async () => {
        const result = await pasted(word);
        record({ app: "android", variant, host: "quiet", round, part: "middle at once", word, ...result });
        const [, y, seen, status] = result.path.at(-1);
        if (result.first === null || !seen || status !== "1 of 1")
          failures.push(`cold-${variant}-${round}-${word}: ended at y ${y}, on screen: ${seen}, "${status}"`);
      });
  });
/** Jumps from the messages list, without find: where the message is every 0.25 s until 5 s later. */
const jumps = [];
const onlyJumps = () =>
  inTurn(async (variant, round) => {
    // A jump goes to a message of the reader's, so only words that stand in one.
    for (const word of ["hollowspire", "jasperlune", "thistledove", "cindervane"])
      await attempt(`jump-${variant}-${round}-${word}`, variant, async () => {
        const seq = await placeOfWord(variant, agentId, word);
        // The app starts anew each time, so the chat opens at the message of the jump before.
        const opened = (await ask("texts")).filter(([text]) =>
          /hollowspire|jasperlune|thistledove|cindervane|marzipanel/.test(text),
        );
        const start = Date.now();
        await ask("jump", { seq });
        const seen = [];
        while (Date.now() - start < 5000) {
          const place = (await ask("texts")).find(([text]) => text.includes(word));
          seen.push([Date.now() - start, place?.[1] ?? null]);
          await sleep(250);
        }
        jumps.push({ variant, round, word, opened, seen });
        console.log("JUMP", JSON.stringify(jumps.at(-1)));
        if (seen.at(-1)[1] !== 180) {
          console.log("ON SCREEN", seq, JSON.stringify(await ask("texts")));
          if (round < 3) picture(`jump-${variant}-${round}-${word}`);
        }
        writeFileSync(`${OUT}/jumps.json`, JSON.stringify(jumps));
      });
  });
/** Only the common word, each version in turn and the order turned round every time, so a slow stretch hits all. */
async function onlyCommon() {
  await resize("540x1200", 210);
  for (let round = 1; round <= rounds; round += 1)
    for (const variant of round % 2 ? variants : variants.toReversed()) {
      adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
      if (known.size > 0) known.add(variant);
      await startHost(variant);
      await waitForIndex(variant);
      await attempt(`common-${variant}-${round}`, variant, async () => {
        await search(WORDS.none);
        for (let turn = 1; turn <= 6; turn += 1)
          for (const part of ["last", "common"])
            record({ app: "android", variant, host: "quiet", round, part, ...(await search(WORDS[part])) });
      });
      await stopHost();
    }
}
async function onlyOldWords() {
  for (const variant of variants) {
    await resize("1080x2376", 443);
    adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
    if (known.size > 0) known.add(variant);
    await startHost(variant);
    await waitForIndex(variant);
    await oldWords(variant, "quiet");
    await startLoad(variant, agentId);
    await oldWords(variant, "busy");
    await stopLoad();
    await stopHost();
  }
}

async function film(name, run) {
  const path = `/sdcard/${name}.mp4`;
  const camera = spawn("adb", ["shell", `screenrecord --bit-rate 8000000 --time-limit 60 ${path}`]);
  const done = new Promise((resolve) => camera.on("exit", resolve));
  await sleep(2000);
  try {
    await run();
  } finally {
    shell("pkill -INT screenrecord || true");
    await done;
    await sleep(1000);
    adb("pull", path, `${OUT}/films/${name}.mp4`);
  }
}
/** Three presses of the arrow, then closing at the oldest match, with the keyboard up. */
async function films(variant) {
  mkdirSync(`${OUT}/films`, { recursive: true });
  await attempt(`films-${variant}`, variant, async () => {
    await search(WORDS.common);
    await film(`three-presses-${variant}`, async () => {
      for (let press = 0; press < 3; press += 1) {
        await tap({ label: "Next match" });
        await sleep(3000);
      }
    });
  });
  await attempt(`films-close-${variant}`, variant, async () => {
    const { status } = await search(WORDS.common);
    await step("Previous match", status);
    await sleep(2000);
    await film(`close-at-the-oldest-${variant}`, async () => {
      await tap({ label: "Close Find" });
      await sleep(4000);
    });
  });
}

/** Reads somewhere, starts the app again three times, and makes the window half as wide and whole again. */
const reopened = [];
const onlyReopen = () =>
  inTurn(async (variant, round) => {
    for (const swipes of [3, 7, 12, 20])
      await attempt(`reopen-${variant}-${round}-${swipes}`, variant, async () => {
        await openChat(variant);
        await ask("press", { testID: "scroll-to-bottom-button" }).catch(() => {});
        await sleep(2000);
        for (let swipe = 0; swipe < swipes; swipe += 1) {
          shell("input swipe 270 400 270 1000 250");
          await sleep(500);
        }
        await sleep(4000);
        const before = await ask("place", { agentId });
        const seen = [];
        const look = async (what) => {
          const now = await ask("place", { agentId });
          seen.push([what, now]);
          if (now.id !== before.id || now.seq !== before.seq) {
            failures.push(`${variant} ${swipes} swipes, ${what}: ${JSON.stringify(before)} -> ${JSON.stringify(now)}`);
            picture(`reopen-${variant}-${round}-${swipes}-${what}`);
          }
        };
        for (const time of [1, 2, 3]) {
          await openChat(variant);
          await sleep(3000);
          await look(`start ${time}`);
        }
        // At 160 dots an inch a pixel is a dp: the iPad's whole width and its half.
        for (const [what, size] of [["whole", "1024x1180"], ["half", "507x1180"], ["whole again", "1024x1180"], ["half again", "507x1180"]]) {
          await resize(size, 160);
          await sleep(5000);
          await look(what);
        }
        await resize("540x1200", 210);
        reopened.push({ variant, round, swipes, before, seen });
        console.log("REOPEN", JSON.stringify(reopened.at(-1)));
        writeFileSync(`${OUT}/reopen.json`, JSON.stringify(reopened));
      });
  });

shell("settings put secure show_ime_with_hard_keyboard 1");
if (process.env.MODE === "reopen") await onlyReopen();
else if (process.env.MODE === "old") await onlyOldWords();
else if (process.env.MODE === "common") await onlyCommon();
else if (process.env.MODE === "cold") await onlyCold();
else if (process.env.MODE === "jump") await onlyJumps();
else if (process.env.MODE === "short") await short();
else if (process.env.MODE === "round2") await round2();
else if (process.env.MODE === "final") await final();
else if (process.env.MODE?.startsWith("probe")) await onlyProbe();
else await everything();
async function everything() {
  for (let round = 1; round <= rounds; round += 1) {
    for (const variant of variants) {
      console.log(`== round ${round} ${variant}`);
      await resize("540x1200", 210);
      // The same host and chat, so the app of the other variant may stay as it is under this one.
      adb("install", "-r", "-g", `/tmp/apk/${variant}.apk`);
      if (known.size > 0) known.add(variant);
      await startHost(variant);
      console.log("index ready after ms", Math.round(await waitForIndex(variant)));
      await sample(variant, "quiet", round);
      if (round <= busyRounds) {
        await startLoad(variant, agentId);
        await sample(variant, "busy", round);
        await stopLoad();
      }
      if (round === 1) {
        await resize("1080x2376", 443);
        for (const theme of ["light", "dark"]) await pictures(variant, theme);
        await checks(variant);
        await resize("540x1200", 210);
        await films(variant);
      }
      await stopHost();
    }
  }
}
writeFileSync(`${OUT}/android-failures.json`, JSON.stringify(failures, null, 1));
console.log("failures:", failures);
process.exit(process.env.MODE && failures.length > 0 ? 1 : 0);
