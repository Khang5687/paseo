// Lab only. control.mjs <variant...>: Send by finger with the last word still underlined.
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { WebSocketServer } from "ws";
import { OUT, adb, findGlass, keyboardUp, keysAt, nodes, picture, press, readKeys, shell, sleep, touch, unfinished } from "./phone.mjs";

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
/** Empties the box and opens the keyboard anew: it may still write to a box that is gone. */
async function clear() {
  shell("input keycombination 113 29; input keyevent 67");
  await sleep(800);
  if (keyboardUp()) shell("input keyevent 4");
  await sleep(1200);
  await openKeyboard();
}
/** Whether letters still reach the box. `q` is taken away again. */
async function isDead() {
  await ask("written");
  press("q");
  await sleep(900);
  const dead = !(await ask("written")).some(([, what]) => what === "change");
  if (!dead) shell("input keyevent 67");
  await sleep(500);
  return dead;
}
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
  const dead = await isDead();
  if (dead) {
    count(key, "keyboard dead after");
    console.log("  the keyboard writes to nothing");
    picture(`${key.replaceAll(" ", "-")}-dead`);
    writeFileSync(`${OUT}/${key.replaceAll(" ", "-")}-dead.txt`, shell("dumpsys input_method").slice(0, 60_000));
  }
  if (left || dead) await clear();
}
/** Two different messages: he types the second `pause` ms after his finger left Send. */
async function twoMessages(title, key, first, second, pause, slow = false) {
  const one = await type(first);
  if (slow) await sleep(late * 3 + 1500);
  await ask("written");
  const before = await received(title);
  const at = await button(SEND);
  const letters = keysAt(second, 90, 50 + pause);
  const again = letters.at(-1).up + 120;
  touch([{ at, down: 0, up: 50 }, ...letters, { at, down: again, up: again + 50 }]);
  if (slow) {
    await sleep(300);
    picture(`${key.replaceAll(" ", "-")}-second-sent`);
    await sleep(3400);
    picture(`${key.replaceAll(" ", "-")}-sending`);
  }
  await settle(title, slow);
  const log = await ask("written");
  const got = (await received(title)).slice(before.length);
  const left = shown();
  console.log(`${key} pause ${pause} "${one}" then ${second}: arrived ${JSON.stringify(got)}; box "${left}"; ${line(log)}`);
  count(key, "pairs");
  const full = got.length === 2 && got[0] === one && got[1].normalize("NFD").replace(/[^a-z]/gi, "").length >= new Set(second).size - 1;
  if (full) count(key, "both once, in order");
  else count(key, got.length === 2 ? "second lost letters" : `arrived ${got.length}, box "${left}"`);
  check(`${key} ${first} ${second} ${pause}`, full && !left);
  const dead = await isDead();
  if (dead) count(key, "keyboard dead after");
  if (left || dead) await clear();
}

const isEnglish = process.env.LAB.startsWith("en");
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
  const step = async (name, run) => {
    try {
      await run();
    } catch (error) {
      failures.push(`${variant} ${name}`);
      console.log(variant, name, "FAILED", error.stack?.slice(0, 900));
      picture(`${variant}-${name.replaceAll(" ", "-")}-failed`);
      late = 0;
      await sleep(8000);
      if (keyboardUp()) await clear();
      await ask("written").catch(() => {});
    }
  };
  const go = async (title) => {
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
    await openKeyboard();
    const slug = (name) => `${variant}-${name}`;
    await step("typing", async () => {
      await type(WORDS[0]);
      picture(slug("1-typing"));
      await clear();
    });
    for (const [i, letters] of WORDS.entries())
      await step(`double ${letters}`, () => doubleTap(quiet, `${variant} normal line`, letters, GAPS[i % 10]));
    for (const [i, letters] of (isEnglish ? ["good morning", "see you", "thank you"] : ["xin chaof", "caarm own", "hen gawpj"]).entries())
      await step(`double ${letters}`, () => doubleTap(quiet, `${variant} normal line, two words`, letters, [50, 80, 120][i]));
    const pairs = pick("mootj hai ba boons nawm saus", "one two three four five six");
    for (const [i, pause] of [100, 300, 500, 800, 1200, 2000].entries())
      await step(`pair ${pause}`, () => twoMessages(quiet, `${variant} two messages, normal line, pause ${pause}`, pairs[i], pairs[(i + 1) % 6], pause));
    late = 2000;
    await sleep(3000);
    for (const [i, letters] of pick("chaamj mangj yeeus dowij laau", "slow long far high deep").entries())
      await step(`slow ${letters}`, () => doubleTap(quiet, `${variant} slow line`, letters, [40, 60, 90, 120, 150][i], { slow: true, saved: true }));
    for (const [i, letters] of pick("nhanh voij gaaps", "quick rush hurry").entries())
      await step(`slow at once ${letters}`, () => doubleTap(quiet, `${variant} slow line, sent before the host had the draft`, letters, [40, 90, 150][i], { slow: true }));
    const far = pick("bayr tams chins muwowif", "seven eight nine ten");
    for (const [i, pause] of [500, 1200, 2000].entries())
      await step(`slow pair ${pause}`, () => twoMessages(quiet, `${variant} two messages, slow line, pause ${pause}`, far[i], far[i + 1], pause, true));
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
