// Lab only. control.mjs <variant...>: Send by finger with the last word still underlined.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { WebSocketServer } from "ws";
import { OUT, swipe, adb, findGlass, keyboardUp, keysAt, nodes, picture, press, readKeys, shell, sleep, touch, unfinished } from "./phone.mjs";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const { serverId, chats, agents } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const { DaemonClient } = await import(process.env.CLIENT);
const host = new DaemonClient({
  url: "ws://127.0.0.1:6812/ws", clientId: "lab-eye", clientType: "cli", appVersion: "0.99.0",
});
await host.connect();
/** What the agent got from him, in order. */
async function received(title) {
  const { entries } = await host.fetchAgentTimeline(agents[title], { limit: 500 });
  return entries.flatMap(({ item }) => (item.type === "user_message" ? [item.text.trim().normalize()] : []));
}

// The slow line: each piece arrives this many ms later, in order, both ways.
let late = 0;
createServer((phoneSide) => {
  const hostSide = connect(6812, "127.0.0.1");
  for (const [from, to] of [[phoneSide, hostSide], [hostSide, phoneSide]]) {
    let last = 0;
    from.on("data", (piece) => {
      last = Math.max(last, Date.now() + late);
      setTimeout(() => to.destroyed || to.write(piece), last - Date.now());
    });
    from.on("close", () => to.destroy());
    from.on("error", () => to.destroy());
  }
}).listen(6813, "127.0.0.1");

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
async function launch() {
  shell(`am force-stop ${APP}`);
  await sleep(1500);
  for (const port of [6900, 6813]) adb("reverse", `tcp:${port}`, `tcp:${port}`);
  const hello = new Promise((resolve) => (onHello = resolve));
  shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello, sleep(90_000)]))) throw new Error("the app never said hello");
  await sleep(6000);
}

const failures = [];
const check = (what, ok) => {
  console.log(ok ? "  ok  " : "  RED ", what);
  if (!ok) failures.push(what);
};
const editor = () => {
  const all = nodes().filter((n) => n.cls === "android.widget.EditText");
  if (!all.length) throw new Error("no message box");
  return all.at(-1);
};
/** What Android itself shows in the box; its hint counts as nothing. */
const shown = () => {
  const { text, hint } = editor();
  return text === hint || /^Message/.test(text) ? "" : text;
};
const SEND = "^(Send message|Send and steer)$";
let shift = null;
/** The middle of a button on the glass. React's numbers, moved to where Android has them. */
async function button(label) {
  const found = await ask("labelled", { label });
  if (!found) throw new Error(`no button ${label}`);
  const [x, y, width, height] = found.box.map((n) => n * 3);
  const mine = { x: x + width / 2, y: y + height / 2 };
  if (!shift) {
    const real = nodes().findLast((n) => new RegExp(label).test(n.says) && n.y2 > n.y1);
    if (!real) throw new Error(`Android has no ${label}`);
    shift = { x: real.x - mine.x, y: real.y - mine.y };
    console.log("React to glass", JSON.stringify(shift));
  }
  return { x: Math.round(mine.x + shift.x), y: Math.round(mine.y + shift.y), says: found.says };
}
async function openKeyboard() {
  if (keyboardUp()) return;
  touch([{ at: editor(), down: 0, up: 60 }]);
  await sleep(1800);
  if (!keyboardUp()) throw new Error("the keyboard stays away");
}
/** Empties the box. The app closes the keyboard on Send, so the box may have lost the focus. */
async function clear() {
  await openKeyboard();
  shell("input keycombination 113 29; input keyevent 67");
  await sleep(1000);
  if (shown()) throw new Error("the box does not empty");
}
/** Send with the keyboard up, and the box with the keyboard down. */
let sendAt = null;
let boxAt = null;
let held = null;
/** The word Gboard makes of the keys, as the app has it. */
async function type(keysToPress) {
  await openKeyboard();
  await ask("written");
  press(keysToPress);
  await sleep(700);
  const changes = (await ask("written")).filter(([, what]) => what === "change");
  const word = String(changes.at(-1)?.[2] ?? "").trim().normalize();
  if (!word) throw new Error(`typing ${keysToPress} gave nothing`);
  held = unfinished();
  return word;
}
const line = (log) => {
  const start = log.find(([, what]) => what === "send")?.[0] ?? log[0]?.[0] ?? 0;
  return log.map(([at, what, value]) => `${at - start}:${what}${value === "" ? "" : `=${value}`}`).join(" ");
};
const settle = async (title, slow) => {
  await sleep(slow ? late * 2 + 6000 : 3000);
  if (title.endsWith("quiet")) await host.waitForFinish(agents[title], 60_000);
};
const tally = {};
const count = (key, what) => {
  tally[key] ??= {};
  tally[key][what] = (tally[key][what] ?? 0) + 1;
};

/** One double tap: `gap` ms from the first touch to the second. */
async function doubleTap(title, key, letters, gap, { slow = false, saved = false } = {}) {
  const word = await type(letters);
  // Long enough for the host to have the words as his draft, and to say so.
  if (saved) await sleep(late * 3 + 1500);
  const before = await received(title);
  const at = await button(SEND);
  if (gap === 40) picture(`${key.replaceAll(" ", "-")}-underlined-${gap}`);
  const finger = Math.min(gap / 2, 60);
  const jitter = { x: at.x + 6, y: at.y - 5 };
  const times = touch([
    { at, down: 0, up: finger },
    { at: jitter, down: gap, up: gap + finger },
  ]);
  if (slow) {
    await sleep(3600);
    picture(`${key.replaceAll(" ", "-")}-on-its-way`);
  }
  await settle(title, slow);
  const log = await ask("written");
  const got = (await received(title)).slice(before.length);
  const times2 = got.filter((text) => text === word).length;
  const others = got.filter((text) => text !== word);
  const emptied = log.findIndex(([, what]) => what === "reset");
  const back = log.slice(emptied + 1).filter(([, what, v]) => /change|replace/.test(what) && v !== "");
  const left = shown();
  const pressedOther = log.filter(([, what, v]) => what === "other button" && v === true).length;
  console.log(
    `${key} ${word} (${at.says}) unfinished ${JSON.stringify(held)} real gap ${Math.round(times[2] - times[0])} ms, first held ${Math.round(times[1] - times[0])}; arrived ${times2}; box "${left}"; ${line(log)}`,
  );
  count(key, "taps");
  if (held) count(key, "word unfinished");
  count(key, `arrived ${times2}x`);
  if (others.length) count(key, `other text ${JSON.stringify(others)}`);
  if (left) count(key, "box not empty");
  if (back.length) count(key, "came back into the box");
  if (pressedOther) count(key, "hit Stop or Voice");
  check(`${key} ${word} ${gap}`, times2 === 1 && !others.length && !left && !back.length && !pressedOther);
  if (left) await clear();
}
/** The keys and the double tap in one go: Send is hit `behind` ms after the last letter. */
async function straightAway(title, key, letters, behind, gap, slow = false) {
  await openKeyboard();
  await ask("written");
  const before = await received(title);
  const keys = keysAt(letters, 100);
  const first = keys.at(-1).up + behind;
  const at = sendAt;
  touch([...keys, { at, down: first, up: first + 30 }, { at, down: first + gap, up: first + gap + 40 }]);
  await settle(title, slow);
  const log = await ask("written");
  const got = (await received(title)).slice(before.length);
  const sent = log.filter(([, what]) => what === "send").map(([, , text]) => text.trim().normalize());
  const emptied = log.findIndex(([, what]) => what === "reset");
  const back = log.slice(emptied + 1).filter(([, what, v]) => /change|replace/.test(what) && v !== "");
  const left = shown();
  const fine = got.length === 1 && got[0] === sent[0] && !left && !back.length;
  const last = log.findLast(([at, what]) => what === "change" && at <= log[emptied][0]);
  console.log(`${key} ${letters} behind ${behind} gap ${gap}: arrived ${JSON.stringify(got)}; box "${left}"; last letter ${log[emptied][0] - (last?.[0] ?? 0)} ms before; ${line(log.slice(Math.max(0, emptied - 2)))}`);
  count(key, "taps");
  count(key, `arrived ${got.length}x`);
  if (left) count(key, "box not empty");
  if (back.length) count(key, "came back into the box");
  check(`${key} ${letters} ${behind} ${gap}`, fine);
  if (left) await clear();
}
/** The whole word must arrive, once. `act` types it with Send right behind; `want` is the word. */
async function wholeWord(title, key, want, act, { slow = false, busy = false } = {}) {
  await openKeyboard();
  await ask("written");
  const before = await received(title);
  await act();
  if (busy) {
    await sleep(1500);
    await host.waitForFinish(agents[title], 60_000);
    await sleep(2500);
    await host.waitForFinish(agents[title], 60_000);
  }
  await settle(title, slow);
  const log = await ask("written");
  const got = (await received(title)).slice(before.length).map((text) => text.toLowerCase());
  const left = shown();
  const at = log.findIndex(([, what]) => what === "send");
  const heard = log.find(([, what]) => what === "heard");
  if (heard && at >= 0) (waits[key] ??= []).push(heard[0] - log[at][0]);
  // Send came before the app had heard of any word: nothing goes, nothing is lost.
  if (at < 0 && !got.length && left) {
    console.log(`${key} ${want}: no Send, the words stay in the box "${left}"`);
    count(key, "tap before any word, words stay");
    return clear();
  }
  const whole = got.filter((text) => text === want).length;
  const short = got.filter((text) => text !== want);
  console.log(`${key} ${want}: arrived ${JSON.stringify(got)}; box "${left}"; ${line(log.slice(Math.max(0, at - 1)))}`);
  count(key, "rounds");
  count(key, `whole ${whole}x`);
  if (short.length) count(key, "arrived otherwise");
  if (left) count(key, "box not empty");
  check(`${key} ${want}`, whole === 1 && !short.length && !left);
  if (left) await clear();
}
/** He taps Send and is gone `after` ms later. The message arrives once, or stands in the box. */
async function gone(title, key, letters, how, after) {
  await openKeyboard();
  await ask("written");
  const before = await received(title);
  press("ok ");
  await sleep(900);
  const keys = keysAt(letters, 100);
  const first = keys.at(-1).up + 40;
  const at = (ms) => (Math.max(0, first + 30 + ms) / 1000).toFixed(3);
  const leave = {
    // The `input` program itself needs some time to start.
    home: `sleep ${at(after - 150)}; input keyevent 3`,
    "screen off": `sleep ${at(after - 150)}; input keyevent 26`,
    killed: `sleep ${at(after)}; kill -9 $(pidof ${APP})`,
  }[how];
  touch([...keys, { at: sendAt, down: first, up: first + 30 }], leave);
  await sleep(6000);
  const whileAway = (await received(title)).slice(before.length);
  let log = [];
  if (how === "killed") {
    await launch();
    await ask("go", { serverId, workspaceId: chats[title] });
    await sleep(8000);
  } else {
    if (how === "screen off") shell("input keyevent 224; wm dismiss-keyguard");
    await sleep(500);
    shell(`am start -n ${APP}/.MainActivity`);
    await sleep(6000);
    log = await ask("written");
  }
  if (title.endsWith("quiet")) await host.waitForFinish(agents[title], 60_000);
  const got = (await received(title)).slice(before.length);
  const left = shown();
  console.log(`${key} ${letters} ${after} ms: while away ${JSON.stringify(whileAway)}, in the end ${JSON.stringify(got)}; box "${left}"; ${line(log)}`);
  count(key, "rounds");
  count(key, `arrived ${got.length}x, box ${left ? "has it" : "empty"}`);
  check(`${key} ${letters} ${after}`, got.length + (left ? 1 : 0) === 1);
  if (left) await clear();
}
/** The first message of a new chat, and the app is killed. It must have made a chat, or stand in the box. */
async function newChat(variant, i, letters, after) {
  const title = `${variant} quiet`;
  const key = `${variant} new chat, Send, then killed`;
  const setup = { provider: "mock", cwd: `/tmp/lab-projects/${variant}-quiet`, modeId: "load-test", model: "e2e-fast-stream", thinkingOptionId: null, providerOptions: {} };
  const target = { kind: "draft", draftId: `lab-draft-${i}`, setup };
  const ids = async () => (await host.fetchAgents()).entries.map((entry) => entry.agent.id);
  const before = await ids();
  if (keyboardUp()) shell("input keyevent 4");
  await ask("go", { serverId, workspaceId: chats[title], target });
  await sleep(4000);
  await openKeyboard();
  press("ok ");
  await sleep(1500);
  const spot = await button(SEND);
  if (i === 0) picture(`${variant}-new-chat`);
  const keys = keysAt(letters, 100);
  const first = keys.at(-1).up + 40;
  await ask("written");
  touch([...keys, { at: spot, down: first, up: first + 30 }], `sleep ${((first + 30 + after) / 1000).toFixed(3)}; kill -9 $(pidof ${APP})`);
  await sleep(6000);
  const made = (await ids()).filter((id) => !before.includes(id));
  const got = [];
  for (const id of made) {
    const { entries } = await host.fetchAgentTimeline(id, { limit: 50 });
    got.push(...entries.flatMap(({ item }) => (item.type === "user_message" ? [item.text] : [])));
  }
  await launch();
  await ask("go", { serverId, workspaceId: chats[title], ...(made.length ? {} : { target }) });
  await sleep(8000);
  const left = made.length ? "" : shown();
  console.log(`${key} ${letters} ${after} ms: made ${JSON.stringify(got)}; box "${left}"`);
  count(key, "rounds");
  count(key, `${got.length} chat made, box ${left ? "has it" : "empty"}`);
  check(`${key} ${letters} ${after}`, got.length + (left ? 1 : 0) === 1);
}
const waits = {};
/** A first word that the app has for sure, then the last word and Send in one go. */
const behindLast = async (letters, behind, gap = 100) => {
  press("ok ");
  await sleep(900);
  const keys = keysAt(letters, gap);
  const first = keys.at(-1).up + behind;
  touch([...keys, { at: sendAt, down: first, up: first + 30 }]);
};
/** The finger glides over the keys, and Send comes `behind` ms after it lifts. */
const glide = (letters, behind) => swipe([...letters].map((letter) => keysAt(letter)[0].at), behind === null ? null : { at: sendAt, behind });

/**
 * Two different messages. Send closes the keyboard, so he taps the box again, types, and taps Send
 * once the word is there. The emulator is slow, so each step waits for what it needs on the glass.
 */
async function twoMessages(title, key, first, second, pause, slow = false) {
  const one = await type(first);
  if (slow) await sleep(late * 3 + 1500);
  const before = await received(title);
  await ask("written");
  const start = Date.now();
  touch([{ at: sendAt, down: 0, up: 50 }, { at: sendAt, down: 100, up: 150 }]);
  await sleep(pause);
  await openKeyboard();
  const log = await ask("written");
  touch(keysAt(second, 90));
  let word = "";
  for (let quiet = 0, i = 0; quiet < 2 && i < 60; i += 1) {
    await sleep(80);
    const news = await ask("written");
    log.push(...news);
    const typed = news.findLast(([, what]) => what === "change");
    if (typed) word = typed[2].trim().normalize();
    quiet = typed || !word ? 0 : quiet + 1;
  }
  if (slow) picture(`${key.replaceAll(" ", "-")}-typing-second`);
  const took = Date.now() - start;
  touch([{ at: sendAt, down: 0, up: 50 }, { at: sendAt, down: 100, up: 150 }]);
  if (slow) {
    await sleep(300);
    picture(`${key.replaceAll(" ", "-")}-second-sent`);
  }
  await settle(title, slow);
  log.push(...(await ask("written")));
  const got = (await received(title)).slice(before.length);
  const left = shown();
  console.log(`${key}, second Send after ${took} ms; "${one}" then "${word}": arrived ${JSON.stringify(got)}; box "${left}"; ${line(log)}`);
  count(key, "pairs");
  const fine = got.length === 2 && got[0] === one && got[1] === word && !left;
  count(key, fine ? "both once, in order, box empty" : `arrived ${got.length}, box ${left ? "not empty" : "empty"}`);
  check(`${key} ${first} ${second} ${pause}`, fine);
  if (left) await clear();
}

/** "hi", then "hello" at 30 ms a letter right behind the send: on the glass, or on a keyboard with keys. */
async function quickHello(title, key, onGlass) {
  await openKeyboard();
  await ask("written");
  const before = await received(title);
  if (onGlass) {
    await type("hi");
    const keys = keysAt("hello", 30).map((k) => ({ ...k, down: k.down + 200, up: k.down + 220 }));
    touch([{ at: sendAt, down: 0, up: 40 }, ...keys]);
  } else shell("input keyevent --delay 30 36 37 66 36 33 40 40 43");
  await settle(title);
  const log = await ask("written");
  const got = (await received(title)).slice(before.length);
  const left = shown();
  console.log(`${key}: arrived ${JSON.stringify(got)}; box "${left}"; ${line(log)}`);
  count(key, "rounds");
  count(key, `arrived ${JSON.stringify(got)}, box "${left}"`);
  check(key, got.length === 1 && got[0].toLowerCase() === "hi" && "hello".endsWith(left.toLowerCase()));
  if (left) await clear();
}

/**
 * Two messages on the slow line, only with places and waits known before, since Android's own list
 * of the screen waits until nothing moves, and "Sending…" moves.
 */
async function quickPair(title, key, first, second, name) {
  const one = await type(first);
  await sleep(late * 3 + 1500);
  const before = await received(title);
  await ask("written");
  const start = Date.now();
  touch([{ at: sendAt, down: 0, up: 50 }, { at: sendAt, down: 100, up: 150 }, { at: boxAt, down: 700, up: 750 }]);
  for (let i = 0; i < 30 && !keyboardUp(); i += 1) await sleep(50);
  await sleep(500);
  if (name) picture(`${name}-2-first-on-its-way`);
  const log = await ask("written");
  touch(keysAt(second, 90));
  let word = "";
  for (let i = 0, still = 0; i < 40 && still < 3; i += 1) {
    await sleep(60);
    const news = await ask("written");
    log.push(...news);
    const typed = news.findLast(([, what]) => what === "change");
    if (typed) word = typed[2].trim().normalize();
    still = typed || !word ? 0 : still + 1;
  }
  if (name) picture(`${name}-3-second-typed-first-on-its-way`);
  const took = Date.now() - start;
  touch([{ at: sendAt, down: 0, up: 50 }, { at: sendAt, down: 100, up: 150 }]);
  await sleep(300);
  const answered = (await received(title)).length - before.length;
  if (name) picture(`${name}-4-second-sent`);
  // Until both are there; the control leaves the second in its box.
  let got = [];
  for (let i = 0; i < 30 && got.length < 2; i += 1) {
    await sleep(1000);
    got = (await received(title)).slice(before.length);
  }
  await sleep(late * 2 + 1000);
  got = (await received(title)).slice(before.length);
  log.push(...(await ask("written")));
  const left = shown();
  console.log(`${key}, second Send after ${took} ms, host had ${answered}; "${one}" then "${word}": arrived ${JSON.stringify(got)}; box "${left}"; ${line(log)}`);
  count(key, "pairs");
  const fine = got.length === 2 && got[0] === one && got[1] === word && !left;
  count(key, fine ? "both once, in order, box empty" : `arrived ${got.length}, box ${left ? "not empty" : "empty"}`);
  check(`${key} ${first} ${second}`, fine);
  if (left) await clear();
}

const isEnglish = !process.env.LAB.startsWith("vi");
const pick = (vietnamese, english) => (isEnglish ? english : vietnamese).split(" ");
const WORDS = pick(
  "vieejt tieengs trowif ddejp nhaf muwaf nawngs soong nuis bieenr casch ddowif nguwowif hocj chuwx thaayf banf dduwowngf khoong cuxng",
  "hello water garden yellow bridge summer letter window silver planet orange market finger ticket button pocket doctor engine flower river",
);
const GAPS = [40, 50, 60, 70, 80, 90, 100, 110, 130, 150];
let hasGlass = false;

for (const variant of variants) {
  shift = null;
  late = 0;
  let open = `${variant} quiet`;
  const step = async (name, run) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${variant} ${name}`);
      console.log(variant, name, "FAILED", error.stack?.slice(0, 900));
      picture(`${variant}-${name.replaceAll(" ", "-")}-failed`);
      // Start again from a clean app, so one failure does not spoil what follows.
      const wasLate = late;
      late = 0;
      await launch();
      await ask("go", { serverId, workspaceId: chats[open] });
      await sleep(5000);
      if (shown()) await clear();
      await ask("written");
      late = wasLate;
      await sleep(late * 2);
    }
  };
  const go = async (title) => {
    open = title;
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(800);
    await ask("go", { serverId, workspaceId: chats[title] });
    await sleep(4000);
    await openKeyboard();
  };
  try {
    shell(`pm uninstall ${APP} || true`);
    adb("install", "-g", `/tmp/apk/${variant}.apk`);
    await launch();
    await ask("addHost", { serverId, endpoint: "localhost:6813" });
    await sleep(6000);
    await ask("settings", { updates: { language: "en", uiBaseFontSize: 15, contentFontSize: 15, theme: "dark" } });
    const quiet = `${variant} quiet`;
    const busy = `${variant} busy`;
    await ask("go", { serverId, workspaceId: chats[quiet] });
    await sleep(5000);
    picture(`${variant}-0-chat`);
    if (!hasGlass) {
      await findGlass(editor());
      await sleep(2500);
      readKeys();
      picture("keyboard");
      hasGlass = true;
    }
    // Where the box stands with the keyboard down, and Send with it up.
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(1500);
    boxAt = editor();
    await openKeyboard();
    const slug = (name) => `${variant}-${name}`;
    await step("typing", async () => {
      await type(WORDS[0]);
      sendAt = await button(SEND);
      picture(slug("0-typing-idle"));
      console.log("send", JSON.stringify(sendAt), "box", boxAt.x, boxAt.y, "ime", shell("settings get secure default_input_method").trim());
      await clear();
    });
    if (process.env.LAB.endsWith("l")) {
      const words = isEnglish ? ["one", "two", "three", "four"] : ["mootj", "chaamj", "boons", "saus"];
      for (const [how, waitsFor] of [["home", [60, 200, 350]], ["screen off", [100, 250, 400]], ["killed", [250, 300, 350, 400, 425, 450, 475, 500, 525, 550, 575, 600, 625, 650, 675, 700, 750, 800, 900, 1000]]])
        for (const [i, after] of waitsFor.entries())
          await step(`${how} ${after}`, () => gone(quiet, `${variant} Send, then ${how}`, words[i % 4], how, after));
      for (const [i, after] of [0, 100, 150, 200, 250, 300, 400, 500, 600, 800].entries())
        await step(`new chat ${after}`, () => newChat(variant, i, words[i % 4], after));
      continue;
    }
    if (process.env.LAB.endsWith("n")) {
      const words = isEnglish ? ["one", "two", "three", "four"] : ["mootj", "chaamj", "boons", "saus"];
      for (const [i, after] of [400, 450, 500, 525, 550, 575, 600, 625, 650, 700, 750, 800, 900, 1000].entries())
        await step(`new chat ${after}`, () => newChat(variant, i, words[i % 4], after));
      continue;
    }
    if (process.env.LAB.endsWith("w")) {
      const words = isEnglish
        ? ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].map((w) => [w, w])
        : [["mootj", "một"], ["chaamj", "chậm"], ["dduwowcj", "được"], ["boons", "bốn"], ["saus", "sáu"], ["bayr", "bảy"], ["tams", "tám"], ["chins", "chín"], ["muwowif", "mười"], ["hai", "hai"]];
      const each = async (title, key, list, options) => {
        for (const [i, [letters, want]] of list.entries())
          await step(`${key} ${letters}`, () =>
            wholeWord(title, `${variant} ${key}`, `ok ${want.normalize()}`, () => behindLast(letters, [10, 40, 80, 120][i % 4]), options));
      };
      await each(quiet, "Send behind the last letter", [...words, ...words]);
      for (const [i, [letters, want]] of words.slice(0, 8).entries())
        await step(`usual ${letters}`, () =>
          wholeWord(quiet, `${variant} Send a while after the last letter`, `ok ${want.normalize()}`, () => behindLast(letters, 500 + i * 60)));
      for (const [i, [letters, want]] of words.slice(0, 4).entries())
        await step(`space ${letters}`, () =>
          wholeWord(quiet, `${variant} Send right behind a space`, `ok ${want.normalize()}`, () => behindLast(`${letters} `, 10 + i * 30)));
      for (let i = 0; i < 6; i += 1) await step(`hello glass ${i}`, () => quickHello(quiet, `${variant} hi, Send, hello on the glass`, true));
      await step("paste", async () => {
        await type(isEnglish ? "copied" : "cheps");
        const text = shown().toLowerCase();
        shell("input keycombination 113 29; input keycombination 113 52");
        await sleep(800);
        for (let i = 0; i < 4; i += 1)
          await wholeWord(quiet, `${variant} Send behind a paste`, `ok ${text}`, async () => {
            press("ok ");
            await sleep(900);
            shell("input keyevent 279");
            touch([{ at: sendAt, down: 0, up: 30 }]);
          });
      });
      if (!process.env.LAB.startsWith("he"))
        for (const [i, word] of (isEnglish ? ["hello", "water", "garden", "bridge", "hello", "water"] : ["khoong", "nhanh", "trong", "thanh", "khoong", "nhanh"]).entries())
          await step(`glide ${word}`, async () => {
            // One finger does both, so it needs its time from the last key to Send.
            const behind = [100, 150, 200, 250, 300, 350][i];
            await openKeyboard();
            await ask("written");
            glide(word, null);
            await sleep(1500);
            const seen = shown().toLowerCase().trim();
            await clear();
            if (!seen) return console.log("glide", word, "gave nothing");
            await wholeWord(quiet, `${variant} Send ${behind} ms behind a glided word`, `ok ${seen}`, async () => {
              press("ok ");
              await sleep(900);
              glide(word, behind);
            });
          });
      late = 2000;
      await sleep(3000);
      await each(quiet, "slow line", words.slice(0, 4), { slow: true });
      late = 0;
      await sleep(6000);
      await ask("settings", { updates: { sendBehavior: "queue" } });
      await go(busy);
      for (const [i, [letters, want]] of words.slice(0, 6).entries())
        await step(`queued ${letters}`, async () => {
          await host.sendAgentMessage(agents[busy], "work");
          await sleep(1500);
          await wholeWord(busy, `${variant} queued behind the last letter`, `ok ${want.normalize()}`, async () => {
            await behindLast(letters, [10, 40, 80][i % 3]);
            if (i === 0) picture(slug("queued"));
          }, { busy: true });
        });
      for (let i = 0; i < 5; i += 1)
        await step(`queued pair ${i}`, async () => {
          await host.sendAgentMessage(agents[busy], "work");
          await sleep(1500);
          await openKeyboard();
          await ask("written");
          press("hi");
          await sleep(1200);
          // Send lifts at 30 ms, and the next message starts this long after.
          const start = 30 + [150, 200, 250, 300, 200][i];
          touch([
            { at: sendAt, down: 0, up: 30 },
            ...keysAt("next", 90).map((key) => ({ ...key, down: key.down + start, up: key.up + start })),
          ]);
          await sleep(1500);
          await host.waitForFinish(agents[busy], 60_000);
          await sleep(2500);
          await host.waitForFinish(agents[busy], 60_000);
          const left = shown().toLowerCase();
          const log = await ask("written");
          const queued = log.find(([, what]) => what === "heard")?.[2] ?? log.find(([, what]) => what === "send")?.[2];
          console.log(`${variant} queued, next typed at once: sent "${queued}"; box "${left}"; ${line(log)}`);
          count(`${variant} queued, next typed at once`, `sent "${queued}", box "${left}"`);
          check(`${variant} queued pair ${i}`, queued?.toLowerCase() === "hi" && left === "next");
          await clear();
          await host.waitForFinish(agents[busy], 60_000);
          await sleep(1500);
          await host.waitForFinish(agents[busy], 60_000);
        });
      for (const [key, ms] of Object.entries(waits))
        if (key.startsWith(variant)) console.log(`waits in ms, ${key}: ${ms.sort((a, b) => a - b).join(" ")}`);
      continue;
    }
    if (process.env.LAB.endsWith("p")) {
      const words = isEnglish ? "one two three four five six seven eight nine ten" : "mootj hai ba boons nawm saus bayr tams chins muwowif";
      const list = words.split(" ");
      late = 2000;
      await sleep(3000);
      for (let i = 0; i < 8; i += 1)
        await step(`quick pair ${i}`, () => quickPair(quiet, `${variant} two messages, slow line`, list[i], list[i + 1], i === 0 ? variant : null));
      await step("send button", async () => {
        await type(list[4]);
        await sleep(late * 3 + 1500);
        picture(slug("5-typing"));
        touch([{ at: sendAt, down: 0, up: 50 }]);
        await sleep(1000);
        picture(slug("6-on-its-way"));
        await sleep(2600);
        picture(slug("7-on-its-way-sending"));
        await settle(quiet, true);
      });
      late = 0;
      await sleep(6000);
      await go(busy);
      await step("working button", async () => {
        await type(list[5]);
        touch([{ at: await button(SEND), down: 0, up: 50 }]);
        await sleep(2500);
        picture(slug("8-agent-working"));
      });
      continue;
    }
    for (const [i, letters] of WORDS.entries())
      await step(`double ${letters}`, () => doubleTap(quiet, `${variant} normal line`, letters, GAPS[i % 10]));
    for (const [i, letters] of (isEnglish ? ["good morning", "see you", "thank you"] : ["xin chaof", "caarm own", "hen gawpj"]).entries())
      await step(`double ${letters}`, () => doubleTap(quiet, `${variant} normal line, two words`, letters, [50, 80, 120][i]));
    const quick = pick("mootj hai ba boons nawm saus bayr tams chins muwowif", "one two three four five six seven eight nine ten");
    for (const [i, letters] of [...quick, ...quick].entries())
      await step(`straight ${letters}`, () => straightAway(quiet, `${variant} Send straight behind the last letter`, letters, [10, 40, 80, 120, 200][i % 5], GAPS[(i + (i > 9 ? 3 : 0)) % 10]));
    for (const [i, pause] of [600, 900, 1200, 600, 900].entries())
      await step(`pair ${i}`, () => twoMessages(quiet, `${variant} two messages, normal line`, quick[i], quick[i + 1], pause));
    for (let i = 0; i < 5; i += 1) {
      await step(`hello glass ${i}`, () => quickHello(quiet, `${variant} hi, Send, hello on the glass`, true));
      await step(`hello keys ${i}`, () => quickHello(quiet, `${variant} hi, Enter, hello on real keys`, false));
    }
    late = 2000;
    await sleep(3000);
    for (const [i, letters] of pick("chaamj mangj yeeus dowij laau", "slow long far high deep").entries())
      await step(`slow ${letters}`, () => doubleTap(quiet, `${variant} slow line`, letters, [40, 60, 90, 120, 150][i], { slow: true }));
    for (const [i, letters] of pick("nhanh voij gaaps", "quick rush hurry").entries())
      await step(`slow straight ${letters}`, () => straightAway(quiet, `${variant} slow line, Send straight behind the last letter`, letters, [10, 60, 120][i], [40, 90, 150][i], true));
    late = 3000;
    for (const [i, pause] of [600, 900, 1200, 600].entries())
      await step(`slow pair ${i}`, () => twoMessages(quiet, `${variant} two messages, slow line`, quick[i + 4], quick[i + 5], pause, true));
    await step("on its way picture", async () => {
      await type(quick[2]);
      picture(slug("1-typing"));
      touch([{ at: sendAt, down: 0, up: 50 }]);
      await sleep(1200);
      picture(slug("2-on-its-way-empty-box"));
      await type(quick[3]);
      picture(slug("2-on-its-way-typing-next"));
      await clear();
      await settle(quiet, true);
    });
    late = 0;
    await sleep(6000);
    await go(busy);
    for (const [i, letters] of pick("ddi veef awn nguwr chowi lamf nois nghe ddocj vieets", "walk sleep drink sing work listen read write jump rest").entries())
      await step(`working ${letters}`, () => doubleTap(busy, `${variant} agent working`, letters, GAPS[i]));
    await step("agent working picture", async () => {
      await type(pick("xem", "look")[0]);
      const at = await button(SEND);
      touch([{ at, down: 0, up: 50 }]);
      await sleep(2500);
      picture(slug("3-agent-working-empty-box"));
      await type(pick("nuwax", "again")[0]);
      picture(slug("4-agent-working-typing"));
      await clear();
    });
  } catch (error) {
    failures.push(variant);
    console.log(variant, "FAILED", error.stack?.slice(0, 900));
    picture(`${variant}-failed`);
  }
  writeFileSync(`${OUT}/${variant}-logcat.txt`, adb("logcat", "-d", "-s", "ReactNativeJS"));
  shell("logcat -c || true");
}
console.log("COUNTS", JSON.stringify(tally, null, 1));
console.log(failures.length ? `RED:\n${failures.join("\n")}` : "all green");
process.exit(failures.length ? 1 : 0);
