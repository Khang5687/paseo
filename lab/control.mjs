// Lab only. control.mjs <variant...>: a Run card with thirty lines, in the sheet, by finger.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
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

const nodes = () => {
  shell("uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true");
  const xml = shell("cat /sdcard/ui.xml");
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const of = (name) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "";
    const [x1, y1, x2, y2] = of("bounds").match(/-?\d+/g).map(Number);
    return { id: of("resource-id"), focused: of("focused"), cls: of("class"), x1, y1, x2, y2 };
  });
};
/** Where a view with this ID is on the glass, in pixels. Android's own answer, not React's. */
async function at(id, left = 20) {
  for (; left > 0; left -= 1) {
    const node = nodes().findLast(
      (n) => (id instanceof RegExp ? id.test(n.id) : n.id === id) && n.y2 > n.y1,
    );
    if (node) return node;
    await sleep(700);
  }
  const there = nodes().map((n) => n.id).filter(Boolean);
  throw new Error(`nothing called ${id}: ${JSON.stringify(there).slice(0, 1500)}`);
}
async function tap(id) {
  const n = await at(id);
  shell(`input tap ${Math.round((n.x1 + n.x2) / 2)} ${Math.round((n.y1 + n.y2) / 2)}`);
  await sleep(1200);
}
const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");
const hideKeyboard = async () => {
  if (keyboardUp()) shell("input keyevent 4");
  await sleep(1500);
};
const dp = (pixels) => Math.round(pixels / 3);
/** How far the output is scrolled, how far it can be, and where the sheet stands, in dp. */
async function where(name) {
  await sleep(300);
  const out = await ask("scroller", { testID: "code-run-output" });
  const all = nodes();
  const span = (id) => {
    const n = all.findLast((node) => node.id === id && node.y2 > node.y1);
    return n ? [dp(n.y1), dp(n.y2)] : null;
  };
  const row = {
    out,
    output: span("code-run-output"),
    run: span("code-run-status") ?? span("code-run-close"),
    answer: span("code-run-answer"),
    send: span("code-run-answer-send"),
    focused: all.filter((n) => n.focused === "true").map((n) => n.id || n.cls),
  };
  console.log(name, JSON.stringify(row));
  return row;
}
const finger = (kind, x, y) =>
  shell(`input motionevent ${kind} ${Math.round(x)} ${Math.round(y)}`);
/** A slow finger over the output. What moved is read while it is still down. */
async function drag(name, dy, dx = 0) {
  const n = await at("code-run-output");
  const x = (n.x1 + n.x2) / 2 - 120;
  const from = (n.y1 + n.y2) / 2 - (dy * 3) / 2;
  finger("DOWN", x, from);
  const steps = dx ? 40 : 10;
  for (let i = 1; i <= steps; i += 1)
    finger("MOVE", x + (dx * 3 * i) / steps, from + (dy * 3 * i) / steps);
  await sleep(300);
  picture(`${name}-held`);
  const held = await where(`${name} held`);
  finger("UP", x + dx * 3, from + dy * 3);
  await sleep(1200);
  const after = await where(`${name} after`);
  return { held, after };
}
async function flick(name, dy) {
  const n = await at("code-run-output");
  const x = Math.round((n.x1 + n.x2) / 2 - 120);
  const mid = (n.y1 + n.y2) / 2;
  shell(`input swipe ${x} ${Math.round(mid - dy * 1.5)} ${x} ${Math.round(mid + dy * 1.5)} 90`);
  await sleep(1800);
  return where(name);
}
const failures = [];
const check = (what, ok) => {
  console.log(ok ? "  ok  " : "  RED ", what);
  if (!ok) failures.push(what);
};
const atEnd = (row) => Boolean(row.out) && row.out.offset >= row.out.range - 8;
/** The card is where it was: the sheet did not go with the finger. */
const stays = (row, first) =>
  Boolean(row.run && first.run) && Math.abs(row.run[0] - first.run[0]) <= 2;

const type = (words) => shell(`input text ${words}`);
async function hold() {
  const n = await at("code-run-output");
  const y = n.y2 - 150;
  shell(`input swipe ${n.x1 + 120} ${y} ${n.x1 + 120} ${y} 900`);
  await sleep(1500);
}
async function closeSheet() {
  shell("input keyevent 4");
  await sleep(1500);
}
/** The sheet's own Run button: the chat behind has none with this ID. */
const isOpen = async () =>
  (await ask("boxes", { pattern: "-run-.*C51$" })).some((b) => b.box?.[3] > 0);
async function open() {
  if (await isOpen()) return;
  console.log("  the sheet was closed: open it again");
  await tap("waiting-commands-pill");
  await sleep(1500);
}
async function sheet(s) {
  await tap("waiting-commands-pill");
  await sleep(1500);
  picture(s("00-sheet"));
  await tap(/-run-.*C51$/);
  await sleep(800);
  await tap("code-run-confirm");
  await sleep(9500);
  picture(s("02-prompt"));
  const first = await where(s("02-prompt"));
  check(s("a run opens at its newest line"), atEnd(first));

  const back = await drag(s("03-down"), 110);
  check(s("a drag down shows older lines"), back.held.out.offset < back.held.out.range - 60);
  check(s("the sheet stays while he drags down"), stays(back.held, first));
  const slant = await drag(s("03-slanted"), 90, 90);
  check(s("the sheet stays with a slow slanted drag"), stays(slant.held, first));
  check(
    s("a slow slanted drag scrolls"),
    slant.held.out.offset < back.after.out.offset - 40 || slant.held.out.offset <= 2,
  );
  await flick(s("04-flick-to-top"), 120);
  check(s("a flick down leaves the sheet open"), await isOpen());
  await open();
  const top = await flick(s("04-flick-to-top-again"), 120);
  check(s("flicks reach the first line"), top.out.offset <= 2);
  await open();
  const over = await drag(s("05-down-at-top"), 110);
  check(s("the sheet stays at the first line"), stays(over.held, first));
  await open();
  const up = await drag(s("06-up"), -110);
  check(s("a drag up scrolls"), up.held.out.offset > 60);
  check(s("the sheet stays while he drags up"), stays(up.held, first));
  await flick(s("07-flick-to-end"), -120);
  await open();
  const end = await flick(s("07-flick-to-end-again"), -120);
  check(s("flicks reach the last line"), atEnd(end));
  const past = await drag(s("08-up-at-end"), -110);
  check(s("the sheet stays at the last line"), stays(past.held, end));
  await open();

  await tap("code-run-answer");
  await sleep(2000);
  const typing = await where(s("09-keyboard"));
  picture(s("09-keyboard"));
  console.log("keyboard up", keyboardUp());
  const glass = dp(Number(shell("dumpsys window").match(/type=ime frame=\[0,(\d+)\]/)?.[1] ?? 2376));
  console.log("keyboard from", glass);
  check(
    s("answer and Send are whole with the keyboard"),
    Boolean(typing.answer && typing.send) &&
      typing.send[1] - typing.send[0] >= 28 &&
      typing.send[1] <= glass,
  );
  check(
    s("the last lines are there with the keyboard"),
    atEnd(typing) && Boolean(typing.output) && typing.output[1] - typing.output[0] >= 60,
  );
  type("again");
  await tap("code-run-answer-send");
  await sleep(4500);
  const more = await where(s("10-more-output"));
  picture(s("10-more-output"));
  check(s("new output is followed"), atEnd(more) && more.out.range > typing.out.range);
  await hideKeyboard();
  const quiet = await where(s("11-keyboard-gone"));
  picture(s("11-keyboard-gone"));
  check(s("the sheet is open after the keyboard"), await isOpen());
  check(s("still at the newest line without the keyboard"), atEnd(quiet));
  await open();

  // He holds the one-time code to copy it, then presses Enter: new lines come under a text in use.
  await hold();
  picture(s("12-held-text"));
  const holding = await where(s("12-held-text"));
  await tap("code-run-key-enter");
  await sleep(4500);
  const entered = await where(s("12-enter"));
  picture(s("12-enter"));
  check(
    s("after holding the text, new output is followed"),
    atEnd(entered) && entered.out.range > holding.out.range,
  );
  check(s("after holding the text, the sheet stays"), stays(entered, holding));

  await open();
  const older = await flick(s("13-read-older"), 100);
  await open();
  await tap("code-run-key-enter");
  await sleep(4000);
  const kept = await where(s("13-more-while-older"));
  check(
    s("scrolled up, it stays there"),
    Math.abs(kept.out.offset - older.out.offset) <= 2 && kept.out.range > older.out.range,
  );
  picture(s("13-more-while-older"));
  await open();
  const panel = await at(/-run-.*C51$/);
  // From the words above the Run button, down past the middle of the glass.
  shell(`input swipe 700 ${panel.y1 - 60} 700 ${panel.y1 + 1100} 200`);
  await sleep(1500);
  if (await isOpen()) shell(`input swipe 700 ${panel.y1 - 60} 700 ${panel.y1 + 1100} 200`);
  await sleep(1500);
  check(s("a drag on the rest closes the sheet"), !(await isOpen()));
  await open();
  const again = await where(s("15-reopened"));
  picture(s("15-reopened"));
  check(s("opened again, it is at the newest line"), atEnd(again));
  // Each opening is a new race between the scroll and the layout.
  let short = 0;
  for (let i = 0; i < 6; i += 1) {
    await closeSheet();
    await open();
    if (!atEnd(await where(s(`15-reopened-${i}`)))) short += 1;
  }
  check(s(`opened six more times, always at the newest line (${short} short)`), short === 0);
  await closeSheet();
}
async function place(s, name) {
  picture(s(name));
  let page = await where(s(name));
  for (let i = 0; i < 6 && !(page.output && page.output[1] - page.output[0] > 200); i += 1) {
    shell("input swipe 1040 1900 1040 1100 500");
    await sleep(1200);
    page = await where(s(name));
    picture(s(name));
  }
  if (!page.output) return console.log(name, "shows no output");
  const moved = await drag(s(name), 80);
  check(s(`${name}: the output scrolls`), moved.held.out.offset < page.out.offset - 40);
}

for (const variant of variants) {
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
    for (const size of [15, 18]) {
      const s = (step) => `${variant}-${size}-${step}`;
      try {
        await ask("settings", { updates: { uiBaseFontSize: size, contentFontSize: size } });
        await ask("skin", { skin: "dark" });
        await ask("go", { serverId, workspaceId: chats[`Manager ${variant} ${size}`] });
        await sleep(4000);
        await sheet(s);
        await place(s, "16-chat");
        await ask("route", { path: "/needs-you" });
        await sleep(3000);
        await place(s, "17-needs-you");
      } catch (error) {
        failures.push(s("run"));
        console.log(s("FAILED"), error.stack?.slice(0, 1800));
        picture(s("failed"));
        await launch();
      }
    }
  } catch (error) {
    failures.push(variant);
    console.log(variant, "FAILED", error.stack?.slice(0, 900));
    picture(`${variant}-failed`);
  }
  writeFileSync(`${OUT}/${variant}-logcat.txt`, adb("logcat", "-d", "-s", "ReactNativeJS"));
  shell("logcat -c || true");
}
console.log(failures.length ? `RED:\n${failures.join("\n")}` : "all green");
process.exit(failures.length ? 1 : 0);
