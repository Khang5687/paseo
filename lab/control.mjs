// Lab only. control.mjs <variant...>: a Run card with thirty lines, in the sheet, by finger.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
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
/** How far the output is scrolled, how far it can be, and where the sheet stands, in dp. */
async function where(name) {
  await sleep(300);
  const out = await ask("scroller", { testID: "code-run-output" });
  const all = await ask("boxes", { pattern: "^code-run-" });
  const span = (id) => {
    const n = all.findLast((node) => node.id === id && node.box?.[3] > 0);
    return n ? [n.box[1], n.box[1] + n.box[3]] : null;
  };
  const row = {
    out,
    output: span("code-run-output"),
    run: span("code-run-close"),
    answer: span("code-run-answer"),
    send: span("code-run-answer-send"),
  };
  console.log(name, JSON.stringify(row));
  return row;
}
/** The middle of the output as it shows, in points. */
async function middle() {
  const [x, y] = await at("code-run-close");
  return [Math.round(x - 160), Math.round(y + 40 + 140)];
}
/** A slow finger over the output. The sheet springs back, so its place is read all the way. */
async function drag(name, dy, dx = 0) {
  const [x, y] = await middle();
  return moved(name, "pan", x, Math.round(y - dy / 2), dx, dy, 1500);
}
/** One touch: 40 up, then 120 down, in steps of 5 points. */
async function turn(name) {
  const [x, y] = await middle();
  const from = Math.round(y - 20);
  const ys = [0];
  for (let up = 5; up <= 40; up += 5) ys.push(-up);
  for (let down = -35; down <= 80; down += 5) ys.push(down);
  const samples = ys.map((dy, i) => ({ offsetMs: i * 50, point: { x, y: from + dy } }));
  return moved(name, "path", JSON.stringify({ durationMs: samples.at(-1).offsetMs, samples }));
}
async function moved(name, ...gesture) {
  const start = await where(`${name} start`);
  let most = start;
  let running = true;
  const watch = (async () => {
    while (running) {
      const run = (await ask("boxes", { pattern: "^code-run-close$" })).at(-1)?.box;
      if (run && Math.abs(run[1] - start.run[0]) > Math.abs(most.run[0] - start.run[0]))
        most = { ...most, run: [run[1], run[1] + run[3]] };
      await sleep(60);
    }
  })();
  await handLater("gesture", ...gesture);
  running = false;
  await watch;
  await sleep(1200);
  const after = await where(`${name} after`);
  console.log(name, "sheet moved", most.run[0] - start.run[0]);
  return { held: { ...after, run: most.run }, after };
}
async function handLater(...args) {
  const { execFile } = await import("node:child_process");
  const all = [...args.map(String), "--platform", "ios", "--udid", process.env.DEVICE, "--session", "lab"];
  await new Promise((resolve, reject) =>
    execFile("agent-device", all, { timeout: 240_000 }, (error, out, err) =>
      error ? reject(new Error(`${args.join(" ")}: ${out} ${err}`.slice(0, 1200))) : resolve(out),
    ),
  );
}
async function flick(name, dy) {
  const [x, y] = await middle();
  hand("swipe", x, Math.round(y - dy / 2), x, Math.round(y + dy / 2));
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

const isOpen = async () =>
  (await ask("boxes", { pattern: "-run-.*C51$" })).some((b) => b.box?.[3] > 0);
async function sheet(s) {
  for (let left = 4; left > 0 && !(await isOpen()); left -= 1) {
    clearQuestion();
    await tap("waiting-commands-pill");
    await sleep(2500);
  }
  picture(s("00-sheet"));
  await tap(/-run-.*C51$/);
  await sleep(800);
  await tap("code-run-confirm");
  await sleep(3500);
  picture(s("01-running"));
  await where(s("01-running"));
  await sleep(6000);
  picture(s("02-prompt"));
  clearQuestion();
  let first = await where(s("02-prompt"));
  check(s("a run opens at its newest line"), atEnd(first));

  const turned = await turn(s("03-turn-at-end"));
  check(s("the sheet stays when the finger turns around at the last line"), stays(turned.held, first));
  first = await flick(s("03-end-again"), -120);
  const back = await drag(s("03-down"), 110);
  check(s("a drag down shows older lines"), back.held.out.offset < back.held.out.range - 60);
  check(s("the sheet stays while he drags down"), stays(back.held, first));
  const slant = await drag(s("03-slanted"), 70, 70);
  check(s("the sheet stays with a slanted drag"), stays(slant.held, first));
  await flick(s("04-flick-to-top"), 120);
  const top = await flick(s("04-flick-to-top-again"), 120);
  check(s("flicks reach the first line"), top.out.offset <= 2);
  const over = await drag(s("05-down-at-top"), 110);
  check(s("the sheet stays at the first line"), stays(over.held, first));
  const up = await drag(s("06-up"), -110);
  check(s("a drag up scrolls"), up.held.out.offset > 60);
  check(s("the sheet stays while he drags up"), stays(up.held, first));
  const across = await drag(s("06-slanted-up"), -70, 70);
  check(s("a slanted drag up scrolls"), across.after.out.offset > up.after.out.offset + 30);
  check(s("the sheet stays with a slanted drag up"), stays(across.held, first));
  await flick(s("07-flick-to-end"), -120);
  const end = await flick(s("07-flick-to-end-again"), -120);
  check(s("flicks reach the last line"), atEnd(end));
  const past = await drag(s("08-up-at-end"), -110);
  check(s("the sheet stays at the last line"), stays(past.held, end));

  clearQuestion();
  await tap("code-run-answer");
  await sleep(2000);
  const typing = await where(s("09-keyboard"));
  picture(s("09-keyboard"));
  check(
    s("answer and Send are whole with the keyboard"),
    Boolean(typing.answer && typing.send) && typing.send[1] - typing.send[0] >= 28,
  );
  check(s("the last line is there with the keyboard"), atEnd(typing) && Boolean(typing.output));
  type("again");
  await tap("code-run-answer-send");
  await sleep(4500);
  clearQuestion();
  const more = await where(s("10-more-output"));
  picture(s("10-more-output"));
  check(s("new output is followed"), atEnd(more) && more.out.range > typing.out.range);
  const older = await flick(s("12-read-older"), 100);
  await tap("code-run-answer");
  type("more");
  await tap("code-run-answer-send");
  await sleep(4000);
  clearQuestion();
  const kept = await where(s("13-more-while-older"));
  check(
    s("scrolled up, it stays there"),
    Math.abs(kept.out.offset - older.out.offset) <= 2 && kept.out.range > older.out.range,
  );
  hand("press", 200, 58);
  await sleep(2500);
  check(s("a tap beside the sheet closes it"), !(await isOpen()));
  await tap("waiting-commands-pill");
  await sleep(2000);
  clearQuestion();
  const again = await where(s("15-reopened"));
  picture(s("15-reopened"));
  check(s("opened again, it is at the newest line"), atEnd(again));
  const [, runTop] = await at(/-run-.*C51$/);
  hand("gesture", "pan", 300, Math.round(runTop - 30), 0, 90, 900);
  await sleep(1500);
  const [, runAfter] = await at(/-run-.*C51$/);
  check(s("a short drag on the rest springs back"), Math.abs(runAfter - runTop) <= 2);
  hand("swipe", 300, Math.round(runTop - 30), 300, Math.round(runTop + 400));
  await sleep(2500);
  check(s("a drag on the rest closes the sheet"), !(await isOpen()));
}
async function place(s, name) {
  picture(s(name));
  const page = await where(s(name));
  if (!page.output) return console.log(name, "shows no output");
  const moved = await drag(s(name), 80);
  check(s(`${name}: the output scrolls`), moved.held.out.offset < page.out.offset - 40);
}

for (const variant of variants) {
  try {
    try {
      simctl("uninstall", "booted", APP);
    } catch {}
    simctl("install", "booted", `/tmp/apps/${variant}.app`);
    simctl("ui", "booted", "appearance", "dark");
    await launch();
    await ask("addHost", { serverId, endpoint: "localhost:6812" });
    await sleep(6000);
    for (const size of [15]) {
      const s = (step) => `${variant}-${size}-${step}`;
      try {
        await ask("settings", { updates: { uiBaseFontSize: size, contentFontSize: size } });
        await ask("skin", { skin: "dark" });
        await ask("go", { serverId, workspaceId: chats[`Manager ${variant} ${size}`] });
        await sleep(4000);
        await sheet(s);
        await place(s, "16-chat");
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
}
console.log(failures.length ? `RED:\n${failures.join("\n")}` : "all green");
process.exit(failures.length ? 1 : 0);
