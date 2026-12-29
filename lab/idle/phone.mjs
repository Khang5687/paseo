// Lab only. phone.mjs <out> <rounds> <variant...>: processor time of the Android app per minute while nobody touches it.
import { execFile, execFileSync, fork, spawn } from "node:child_process";
import { randomFillSync } from "node:crypto";
import { crc32, deflateSync, gunzipSync } from "node:zlib";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const { DaemonClient } = await import("../../client/dist/daemon-client.js");
const [out, rounds, ...variants] = process.argv.slice(2);
// Never sh.paseo.debug: that is the owner's own Paseo on his phone.
const APP = "sh.paseo.lab";
const APP_NAME = "Paseo Lab";
const MINUTE = 60_000;
const { serverId, made, streams } = JSON.parse(readFileSync(process.env.WORLD ?? "/tmp/world.json", "utf8"));
const home = made[3];
const adb = (...args) =>
  execFileSync("adb", args, {
    encoding: "utf8",
    maxBuffer: 1 << 26,
    // On the borrowed phone nothing may hang, also with the cable out.
    timeout: process.env.PART === "phone" ? 60_000 : 0,
  });
const shell = (command) => adb("shell", command);
/** A borrowed phone (lab/idle/phone-hour.sh): no root, none of its settings changed, and it stops by itself. */
const isPhone = process.env.PART === "phone";
const last = (text, pattern) => [...text.matchAll(pattern)].at(-1).slice(1).map(Number);
const [WIDTH, HEIGHT] = last(shell("wm size"), /(\d+)x(\d+)/g);
const DENSITY = last(shell("wm density"), /(\d+)/g)[0] / 160;
/** A finger's way, in the points of the emulator's 540x1200 screen. */
const swipe = (x1, y1, x2, y2, ms) => {
  const x = (value) => Math.round((value * WIDTH) / 540);
  const y = (value) => Math.round((value * HEIGHT) / 1200);
  // The keyboard's window can stay a while after the keyboard is gone: a sideways swipe then goes above it.
  let move = 0;
  if (isPhone && y1 === y2 && isKeyboard(whoGetsLater(x(x1), y(y1)))) {
    const above = [620, 500].find((height) => !isKeyboard(whoGets(x(x1), y(height))));
    if (above) move = above - y1;
  }
  touch(x(x1), y(y1 + move), `input swipe ${x(x1)} ${y(y1 + move)} ${x(x2)} ${y(y2 + move)} ${ms}`);
};
const LAUNCHER = isPhone
  ? shell("cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME").trim().split("\n").at(-1).split("/")[0]
  : "";
/** A lock only its owner can open: then he opens it each time, and this script sends no key to a lock screen. */
const isSecure = isPhone && / secure=true/.test(shell("dumpsys window policy"));
/** The shortest run that decides about a build: screen off for each of WAITS, and what works after it. */
const DECIDES = process.env.ORDER === "decide";
const WAITS = (process.env.AWAY ?? "15 120 600").split(" ").map(Number);
function stop(reason, facts = "") {
  console.log("STOP", new Date().toISOString(), reason, facts.replace(/\s+/g, " "));
  save();
  process.exit(3);
}
/** Which app has the screen. A locked or shaded screen counts as somebody else's. */
function screen() {
  const text = shell('dumpsys window | grep -E "mCurrentFocus=|mFocusedApp="; dumpsys power | grep mWakefulness=');
  const lines = text.split("\n").filter((line) => !line.includes("=null"));
  const windows = lines.filter((line) => line.includes("mCurrentFocus="));
  const apps = lines.filter((line) => line.includes("mFocusedApp="));
  const isAwake = !/mWakefulness=(Asleep|Dozing)/.test(text);
  const all = (list, names) => list.every((line) => names.some((name) => line.includes(` ${name}/`)));
  return {
    text,
    isOurs: isAwake && windows.length > 0 && apps.length > 0 && all([...windows, ...apps], [APP]),
    // Asleep on Home or on our app, or awake there: nobody is in the middle of something.
    isFree: all(apps, [APP, LAUNCHER]) && (!isAwake || (windows.length > 0 && all(windows, [APP, LAUNCHER]))),
  };
}
/** Before our app is brought to the front of the borrowed phone. A lock screen that is just leaving gets 5 s. */
function mayEnter() {
  if (!isPhone) return;
  intrude("enter");
  let now = screen();
  for (let time = 0; time < 10 && !now.isFree; time += 1) {
    execFileSync("sleep", ["0.5"]);
    now = screen();
  }
  if (!now.isFree) stop("somebody uses the phone, not coming back to the front", now.text);
}
/** The check that runs on the phone in the same command as the key or the touch: it ends that command. */
const OURS = `ours() { f=$(dumpsys window | grep -E "mCurrentFocus=|mFocusedApp=" | grep -v "=null"); case "$f" in *mCurrentFocus=*mFocusedApp=*|*mFocusedApp=*mCurrentFocus=*) ;; *) echo "NOT OURS nothing $f"; exit 0;; esac; if echo "$f" | grep -qv " ${APP}/"; then echo "NOT OURS $f"; exit 0; fi; }`;
const rehearse = (command, index) => {
  const moment = command.startsWith("input keyevent") ? "key" : index === 3 ? "text" : "";
  const comes = intruder(moment);
  if (comes) console.log("INTRUDER", new Date().toISOString(), moment);
  return comes;
};
/** Every key, touch and word goes through here. On the borrowed phone: only into our app, else the run ends. */
function press(...commands) {
  if (!isPhone) return void shell(commands.join("; "));
  const steps = commands.map((command, index) => `${rehearse(command, index)} ours; ${command}; echo "SENT ${index + 1}"`);
  const said = shell(`${OURS}; ${steps.join("; ")}`);
  console.log("INPUT", new Date().toISOString(), commands.join("; "), "|", said.trim().replace(/\s+/g, " ").slice(0, 300));
  if (said.includes("NOT OURS") || !said.includes(`SENT ${commands.length}`)) stop("our app is not in front, nothing sent to the other one", said);
}
/** The window that would get a finger here: something of another app can lie over ours without being in front. */
const isKeyboard = (who) => /^\S+ InputMethod$/.test(who);
/** Rehearsal only (GHOST): the keyboard's window stays, first for 5 s and then for good. */
let ghosts = 0;
let ghostUntil = 0;
function whoGets(x, y) {
  if (performance.now() < ghostUntil && y > HEIGHT * 0.6) return "pretended InputMethod";
  const dump = shell("dumpsys input");
  for (const [, name, config, region] of dump.matchAll(/^\s*\d+: name='?(.*?)'?, id=.*?inputConfig=(.*?), alpha=.*?touchableRegion=([^,]\S*)/gm)) {
    if (/NOT_VISIBLE|NOT_TOUCHABLE|\bSPY\b/.test(config)) continue;
    for (const rect of region.matchAll(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/g)) {
      const [left, top, right, bottom] = rect.slice(1).map(Number);
      if (x >= left && x < right && y >= top && y < bottom) return name;
    }
  }
  writeFileSync(`${out}/input-windows.txt`, dump);
  return "nobody, or not readable";
}
/** The same, but the keyboard's window gets 8 s to leave. */
function whoGetsLater(x, y) {
  const since = performance.now();
  let who = whoGets(x, y);
  if (!isKeyboard(who)) return who;
  while (isKeyboard(who) && performance.now() - since < 8000) {
    execFileSync("sleep", ["0.5"]);
    who = whoGets(x, y);
  }
  console.log("KEYBOARD window", isKeyboard(who) ? "still there" : "gone", "after", Math.round(performance.now() - since), "ms");
  return who;
}
function touch(x, y, command) {
  if (isPhone) {
    // A message of another app drops down here at any moment.
    if (y < HEIGHT / 5) throw new Error("no touch in the top fifth of a borrowed phone");
    intrude("overlay");
    const who = whoGetsLater(x, y);
    if (!who.includes(` ${APP}/`)) {
      writeFileSync(`${out}/input-windows-${Date.now()}.txt`, shell("dumpsys input"));
      // The keyboard is no other app: no touch, this one thing is not measured, and the run goes on.
      if (isKeyboard(who)) throw new Error(`not touched, the keyboard's window stays: ${who} at ${x},${y}`);
      stop("something else lies over our app there", `${who} at ${x},${y}`);
    }
    intrude(command.split(" ")[1]);
  }
  press(command);
}
const tap = ({ x, y }) => {
  const [left, top] = [Math.round(x * DENSITY), Math.round(y * DENSITY)];
  touch(left, top, `input tap ${left} ${top}`);
};
/** Words in pieces, so that the check comes again after each. */
const type = (text) => press(...(isPhone ? text.split(/(?=%s)/) : [text]).map((part) => `input text '${part}'`));
/** After our app was brought back: the lock screen may still be leaving. Sends nothing. */
function mustBeOurs() {
  if (!isPhone) return;
  let now = screen();
  for (let time = 0; time < 10 && !now.isOurs; time += 1) {
    execFileSync("sleep", ["0.5"]);
    now = screen();
  }
  if (!now.isOurs) stop("our app is not in front", now.text);
}
const pngPart = (name, data) => {
  const body = Buffer.concat([Buffer.from(name), data]);
  const ends = Buffer.alloc(8);
  ends.writeUInt32BE(data.length, 0);
  ends.writeUInt32BE(crc32(body), 4);
  return Buffer.concat([ends.subarray(0, 4), body, ends.subarray(4)]);
};
/** `kind`: 2 for rows of RGB, 6 for RGBA; each row starts with a 0. */
const png = (width, height, kind, rows, level) => {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, kind, 0, 0, 0], 8);
  const start = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([start, pngPart("IHDR", head), pngPart("IDAT", deflateSync(rows, { level })), pngPart("IEND", Buffer.alloc(0))]);
};
/**
 * Of somebody's phone only what is ours: the top fifth, where his messages drop down, is black before the picture is
 * written, there is none while the keyboard shows (it offers his words), and none when our app was not in front after it.
 */
const picture = (file) => {
  mustBeOurs();
  if (!isPhone) return writeFileSync(`${out}/${file}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  if (/mInputShown=true/.test(shell("dumpsys input_method"))) return;
  const raw = gunzipSync(execFileSync("adb", ["exec-out", "screencap | gzip -1"], { maxBuffer: 1 << 27, timeout: 60_000 }));
  if (!screen().isOurs) return;
  const [width, height] = [raw.readUInt32LE(0), raw.readUInt32LE(4)];
  const line = width * 4;
  const pixels = raw.subarray(raw.length - line * height);
  const rows = Buffer.alloc(height * (1 + line));
  for (let y = 0; y < height; y += 1) {
    const at = y * (1 + line) + 1;
    if (y < height / 5) for (let x = 3; x < line; x += 4) rows[at + x] = 255;
    else pixels.copy(rows, at, y * line, (y + 1) * line);
  }
  writeFileSync(`${out}/${file}.png`, png(width, height, 6, rows, 4));
};
/** Rehearsal only: another app comes to the front at the worst moment, INTRUDER says which. */
const OTHER = "am start -a android.settings.SETTINGS > /dev/null; sleep 2;";
/** Rehearsal only: what the stand-in for Google's window says (lab/idle/standin). */
const PLAY_SAYS = {
  play: ["Send app for a security check?", APP_NAME],
  playother: ["Send app for a security check?", "Some Bank"],
  playwords: ["Unsafe app blocked", APP_NAME],
};
let isStillToCome = true;
function intruder(moment) {
  if (!isStillToCome || process.env.INTRUDER !== moment) return "";
  isStillToCome = false;
  if (PLAY_SAYS[moment]) {
    const [title, app] = PLAY_SAYS[moment];
    return `am start -n ${PLAY}/com.google.android.finsky.protectdialogs.activity.${PLAY_WINDOW} --es title '${title}' --es app '${app}'; sleep 2;`;
  }
  return moment === "overlay" ? "input keyevent VOLUME_UP; sleep 1;" : OTHER;
}
function intrude(moment) {
  const command = intruder(moment);
  if (!command) return;
  console.log("INTRUDER", new Date().toISOString(), moment);
  shell(command);
  if (moment !== "overlay") return;
  // The volume bar lies over the app and never comes to the front: a finger there must be refused.
  const region = /name='?[^,\n]*Volume.*?touchableRegion=\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(shell("dumpsys input"));
  if (!region) return void console.log("INTRUDER no volume bar found");
  const [left, top, right, bottom] = region.slice(1).map(Number);
  const [x, y] = [(left + right) >> 1, (top + bottom) >> 1];
  touch(x, y, `input tap ${x} ${y}`);
}
/**
 * The phone's screen goes dark after 30 s. A lone Shift, into our own app only, counts as use and does nothing there;
 * WAKEUP does not count while the screen is lit (seen on the Note 8). Changes no setting.
 */
let staysLit = false;
const USED = "dumpsys power | grep mLastUserActivityTime | head -1";
const KEEP_LIT = `${OURS}; ${USED}; ours; input keyevent SHIFT_LEFT; sleep 0.3; ${USED}`;
function keepLit() {
  // This process waits for it, so that no HOME of its own comes between the check and the Shift.
  const said = shell(KEEP_LIT);
  if (said.includes("NOT OURS")) stop("our app is not in front any more", said);
  const [before, after] = [...said.matchAll(/=(\d+)/g)].map((match) => Number(match[1]));
  if (!(after > before)) stop("cannot keep the screen lit", said);
}
setInterval(() => staysLit && keepLit(), 10_000).unref();
/** Lights the screen and takes the lock screen away, when nobody uses the phone. */
let isStarting = true;
/** Whether the steps that wake a dark screen in the middle of the run may be done: a file the parent's yes puts there. */
const mayWake = () => existsSync(process.env.WAKE ?? "/nowhere");
const wake = () => {
  mayEnter();
  const text = shell("dumpsys power | grep mWakefulness=; dumpsys window | grep mCurrentFocus=");
  if (text.includes("mWakefulness=Awake") && !text.includes("NotificationShade")) return;
  if (!isStarting) stop("the screen is dark or locked, and no key is agreed for that", text);
  shell("input keyevent WAKEUP; wm dismiss-keyguard");
};
/**
 * Only for a screen this script turned off itself, or one its owner just gave us. One command on the phone: still off,
 * only our app or Home there, then the key. A real lock is lit, never dismissed.
 */
const WAKE_OWN = `s=$(dumpsys power | grep -m1 "mWakefulness="); case "$s" in *Asleep*|*Dozing*) ;; *) echo "LIT $s"; exit 0;; esac; f=$(dumpsys window | grep mFocusedApp= | grep -v "=null"); [ -n "$f" ] || f=$(dumpsys activity activities 2> /dev/null | grep ResumedActivity | grep -v null); if [ -z "$f" ] || echo "$f" | grep -qvE " (${APP}|${LAUNCHER})/"; then echo "OTHER $f"; exit 0; fi; input keyevent WAKEUP; ${isSecure ? "" : "wm dismiss-keyguard; "}echo WOKEN`;
/** For up to about 6 s, on the phone itself: OPEN and its clock, DARK, or SHUT. */
const IS_OPEN = `i=0; while [ $i -lt 30 ]; do p=$(dumpsys power | grep -m1 "mWakefulness="); case "$p" in *Awake*) ;; *) echo DARK; exit 0;; esac; f=$(dumpsys window | grep -E "mCurrentFocus=|mFocusedApp=" | grep -v "=null"); case "$f" in *mCurrentFocus=*) if ! echo "$f" | grep -qvE " (${APP}|${LAUNCHER})/" && ! dumpsys window policy | grep -q " showing=true"; then echo "OPEN $(date +%s%3N)"; exit 0; fi;; esac; i=$((i + 1)); sleep 0.1; done; echo "SHUT $f"`;
/** While it is his turn a finger does not end the run. */
let isHisTurn = isSecure;
let isFingerDown = false;
let lastFinger = 0;
const shellLater = (command) =>
  new Promise((resolve, reject) =>
    execFile("adb", ["shell", command], { timeout: 60_000 }, (error, said) => (error ? reject(error) : resolve(said.trim()))),
  );
/** The phone's lock is real: its screen lights up, and he opens it himself. Comes back with the phone's clock then. */
async function hisUnlock() {
  isHisTurn = true;
  const giveUp = performance.now() + 120_000;
  let lights = 0;
  for (let time = 0; ; time += 1) {
    const said = await shellLater(IS_OPEN);
    if (said.startsWith("OPEN")) {
      console.log("OPEN", new Date().toISOString());
      return Number(said.split(" ")[1]);
    }
    if (time === 0) console.log("HIS TURN to unlock", new Date().toISOString());
    if (performance.now() > giveUp || lights === 12) stop("nobody unlocked the phone within 2 minutes", said);
    if (said !== "DARK") continue;
    lights += 1;
    const woken = shell(WAKE_OWN).trim();
    console.log("LIGHT", new Date().toISOString(), woken);
    if (woken.includes("OTHER")) stop("another app is there on the dark screen, nothing sent", woken);
  }
}
/** His finger is gone for 1.5 s: from here a touch ends the run again. */
async function hisTurnOver() {
  const giveUp = performance.now() + 15_000;
  while ((isFingerDown || performance.now() - lastFinger < 1500) && performance.now() < giveUp) await sleep(200);
  isHisTurn = false;
}
/** Lit and open, by a key where that is agreed, by its owner where the lock is real. */
async function ready() {
  if (!isSecure) return wake();
  await hisUnlock();
  await hisTurnOver();
}
function wakeOwn() {
  const said = shell(WAKE_OWN).trim();
  console.log("WAKE", new Date().toISOString(), said);
  if (said.includes("LIT")) stop("somebody lit the screen, nothing sent", said);
  if (said.includes("OTHER") || !said.includes("WOKEN")) stop("another app is there on the dark screen, nothing sent", said);
  // The swipe lock leaves within 5 s. A PIN, a call or anything else stays: the run ends.
  mustBeOurs();
}
/**
 * After an install Google Play can ask "Send app for a security check?". The owner's yes (Q698) is for one button,
 * "Don't send", in that one window, and only when it names our app. Anything else there ends the run without a tap.
 * The checks are those of Lykhoyda/QaReN#1561, tried on a real phone, plus the title and the name.
 */
const PLAY = process.env.PLAY ?? "com.android.vending";
const PLAY_WINDOW = "PlayProtectDialogsActivity";
const PLAY_DUMP = "/data/local/tmp/paseo-debug-window.xml";
const DECLINE = /^don['’]t send$/i;
const SEND = /^(send|send this time|always send unknown apps)$/i;
/** The mark of Google's window when it is in front, else null. */
function playWindow() {
  const text = shell("dumpsys window | grep mCurrentFocus=; true");
  const line = text.split("\n").find((each) => !each.includes("=null")) ?? "";
  const [, token, name, activity] = /mCurrentFocus=Window\{([0-9a-f]+) u0 ([\w.]+)\/([\w.$]+)\}/.exec(line) ?? [];
  return name === PLAY && activity.split(".").at(-1) === PLAY_WINDOW ? token : null;
}
/** Where "Don't send" stands, only when everything in the window is as it must be. Keeps none of its words. */
function readPlay() {
  const xml = shell(`rm -f ${PLAY_DUMP}; timeout 8 uiautomator dump ${PLAY_DUMP} > /dev/null 2>&1; cat ${PLAY_DUMP}; rm -f ${PLAY_DUMP}`);
  const nodes = [...xml.matchAll(/<node\b((?:[^>"]|"[^"]*")*)>/g)].map(([, text]) => {
    const of = Object.fromEntries([...text.matchAll(/([\w-]+)="([^"]*)"/g)].map((pair) => pair.slice(1)));
    const words = of.text.replaceAll("&apos;", "'").replaceAll("&#8217;", "’").trim();
    const [left, top, right, bottom] = (of.bounds.match(/-?\d+/g) ?? []).map(Number);
    return { words, owner: of.package, isButton: of.clickable === "true" && of.enabled === "true", left, top, right, bottom, x: (left + right) >> 1, y: (top + bottom) >> 1 };
  });
  const declines = nodes.filter(({ words }) => DECLINE.test(words));
  const [decline] = declines;
  const covers = (box, { x, y }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom;
  const buttons = decline ? nodes.filter((node) => node.isButton && covers(node, decline)) : [];
  const facts = {
    onlyGoogle: nodes.length > 0 && nodes.every(({ owner }) => owner === PLAY),
    title: nodes.some(({ words }) => words === "Send app for a security check?"),
    namesUs: nodes.some(({ words }) => new RegExp(`(^|[\\s"“'‘])${APP_NAME}($|[\\s"”'’.,])`).test(words)),
    oneDecline: declines.length === 1,
    canSend: nodes.some(({ words }) => SEND.test(words)),
    // The button under that point holds no other words.
    ownButton: buttons.length > 0 && !nodes.some((node) => node.words && node !== decline && buttons.some((button) => covers(button, node))),
  };
  return { facts, decline: Object.values(facts).every(Boolean) ? decline : null };
}
/** One command on the phone: the same window still in front, read again, one "Don't send" in the same place, then the tap. */
function declinePlay(token, { left, top, right, bottom, x, y }) {
  const front = `f() { case "$(dumpsys window | grep mCurrentFocus=)" in *"{${token} "*" ${PLAY}/"*"${PLAY_WINDOW}}"*) return 0;; esac; return 1; }`;
  const forms = ["Don't send", "Don’t send", "DON'T SEND", "DON’T SEND", "Don&apos;t send", "DON&apos;T SEND", "Don&#8217;t send"];
  const same = `grep -F ${forms.map((form) => `-e "text=\\"${form}\\""`).join(" ")}`;
  const lines = `tr '>' '\\n' < ${PLAY_DUMP} 2> /dev/null | ${same}`;
  return shell(
    `${front}; if f; then rm -f ${PLAY_DUMP}; timeout 8 uiautomator dump ${PLAY_DUMP} > /dev/null 2>&1; ` +
      `a=$(${lines} | wc -l); n=$(${lines} | grep -cF 'bounds="[${left},${top}][${right},${bottom}]"'); rm -f ${PLAY_DUMP}; ` +
      `if [ $a = 1 ] && [ $n = 1 ] && f; then input tap ${x} ${y}; echo PRESSED; else echo "MOVED $a $n"; fi; else echo "MOVED away"; fi`,
  );
}
const declined = new Map();
/** Comes back when that window is not there (any more). */
async function answerPlay() {
  let since = performance.now();
  for (let token = playWindow(); token; token = playWindow()) {
    if (process.env.PLAY_TAP !== "yes") stop("Google Play asks something, no tap: the switch is off");
    if (declined.has(token)) {
      if (performance.now() - declined.get(token) > 6000) stop("Google Play's window stays after Don't send");
      await sleep(300);
      continue;
    }
    const { facts, decline } = readPlay();
    if (decline && declined.size < 6) {
      const who = whoGets(decline.x, decline.y);
      if (!who.includes(` ${PLAY}/`)) stop("something else lies over Google Play's window, no tap", who);
      const said = declinePlay(token, decline).trim();
      console.log("PLAY", new Date().toISOString(), said, JSON.stringify(facts));
      if (said === "PRESSED") {
        declined.set(token, performance.now());
        since = performance.now();
        continue;
      }
    }
    if (performance.now() - since > 10_000) stop("Google Play's window is not that question about our app, no tap", JSON.stringify(facts));
    await sleep(500);
  }
}
/** Answers that window whenever it comes up before the promise is settled. */
async function mindPlay(promise) {
  let isOver = false;
  const over = () => (isOver = true);
  promise.then(over, over);
  for (let time = 0; !isOver; time += 1) {
    await answerPlay();
    // Behind a dark screen the question would wait unseen. Only while nobody uses the phone.
    if (!isSecure && time % 15 === 14 && screen().isFree) shell("input keyevent WAKEUP");
    await sleep(1000);
  }
  await answerPlay();
  return promise;
}
async function installOnPhone(file) {
  await ready();
  console.log("INSTALLING", new Date().toISOString());
  let said = "";
  // --user 0: a phone with cloned apps would else get it twice.
  const child = spawn("adb", ["install", "--user", "0", "-g", file]);
  // A stop must not leave it running.
  process.on("exit", () => child.kill());
  for (const pipe of [child.stdout, child.stderr]) pipe.on("data", (data) => (said += data));
  const end = new Promise((resolve) => child.on("exit", resolve));
  for (const moment of Object.keys(PLAY_SAYS)) intrude(moment);
  const code = await mindPlay(Promise.race([end, sleep(180_000, "no end after 180 s")]));
  if (code !== 0) stop("the install did not end well", `${code} ${said.slice(-200)} ${screen().text}`);
  console.log("INSTALLED", new Date().toISOString());
  // The question can come a moment after the install.
  await mindPlay(sleep(3000));
}
const LEAST_MEMORY_KB = Number(process.env.LEAST_MB ?? 1100) * 1024;
/**
 * Runs on the phone itself, because memory can go within a second, and also with the cable out: ends our app when
 * the phone gets short of memory, empty or hot, or when the time is over. It sends no input.
 */
const guardLoop = (leastKb) => `trap '' HUP PIPE; echo "GUARD PID $$ ${APP}"; n=0; low=99999999
while [ $(date +%s) -lt ${process.env.UNTIL ?? 0} ]; do
  v=0; while read -r k v u; do [ "$k" = MemAvailable: ] && break; done < /proc/meminfo
  [ "$v" -lt $low ] && low=$v
  why=; [ "$v" -lt ${leastKb} ] && why=memory
  if [ $((n % 10)) = 0 ]; then
    set -- $(dumpsys battery | grep -E '^ *(level|temperature):')
    [ "\${2:-0}" -le 34 ] && why=battery; [ "\${4:-999}" -ge 430 ] && why=heat
  fi
  if [ -n "$why" ]; then am force-stop ${APP}; echo "GUARD END $why: $((v >> 10)) MB free, $2%, $4 tenths C"; exit 0; fi
  [ $((n % 60)) = 0 ] && echo "GUARD LOW $((low >> 10)) MB at the lowest, now $((v >> 10)), $2%, $4 tenths C"
  n=$((n + 1)); sleep 1
done
am force-stop ${APP}; ${process.env.UNDIM ?? "true"}; echo "GUARD END time"`;
/** A real finger or button, the phone's own or a band's. What this script sends never shows up there. */
const FINGER = /EV_KEY\s+\S+\s+DOWN|ABS_MT_TRACKING_ID\s+(?!f{8})\S/;
async function watchPhone() {
  const lines = (child, each) => {
    let rest = "";
    child.stdout.on("data", (data) => {
      const parts = (rest + data).split(/\r?\n/);
      rest = parts.pop();
      parts.forEach(each);
    });
  };
  // Shown working first: with a limit no phone can meet it must end at once.
  const shown = shell(guardLoop(99_999_998));
  if (!shown.includes("GUARD END memory")) stop("the guard on the phone does not work", shown);
  console.log("GUARD shown working:", shown.trim().split("\n").at(-1));
  const keeper = spawn("adb", ["shell", guardLoop(LEAST_MEMORY_KB)], { stdio: ["ignore", "pipe", "inherit"] });
  lines(keeper, (text) => {
    console.log(text);
    if (text.startsWith("GUARD END")) stop(`guard on the phone, ${text}`);
  });
  keeper.on("exit", () => stop("the guard on the phone is gone, cable or phone"));
  let devices = 0;
  // A terminal of its own (-tt): each line comes at once. The reader stays on the phone after this process: phone-hour.sh ends it.
  const fingers = spawn("adb", ["shell", "-tt", "echo FINGERS PID $$; exec getevent -l"], { stdio: ["pipe", "pipe", "inherit"] });
  process.on("exit", () => (keeper.kill(), fingers.kill()));
  lines(fingers, (text) => {
    if (text.startsWith("FINGERS PID")) console.log(text);
    if (text.startsWith("add device")) devices += 1;
    if (/BTN_TOUCH\s+UP/.test(text)) isFingerDown = false;
    if (!FINGER.test(text)) return;
    if (!isHisTurn) stop("somebody touched the phone", text);
    if (/BTN_TOUCH\s+DOWN/.test(text)) isFingerDown = true;
    lastFinger = performance.now();
  });
  fingers.on("exit", () => stop("no longer sees whether somebody touches the phone"));
  await sleep(4000);
  if (devices === 0) stop("cannot see whether somebody touches the phone");
  console.log("Watches", devices, "input devices for a finger or a button");
}
/** On the phone: stops before it gets too hot, empty or full, or when somebody takes it. */
function guard(isInFront = false) {
  if (!isPhone) return;
  const at = performance.now();
  const battery = shell("dumpsys battery");
  const [level] = last(battery, /^\s*level: (\d+)/gm);
  const [heat] = last(battery, /^\s*temperature: (\d+)/gm);
  const [memory] = last(shell("cat /proc/meminfo"), /MemAvailable:\s+(\d+)/g);
  const [disk] = last(shell("df -k /data"), /\s(\d+)\s+\d+%/g);
  const facts = `${level}%, ${heat / 10} C, ${memory >> 10} MB memory, ${disk >> 10} MB disk`;
  console.log("GUARD", facts);
  const reasons = {
    battery: level <= 34,
    heat: heat >= 430,
    memory: memory < LEAST_MEMORY_KB,
    disk: disk < 1100 * 1024,
    "slow answers": performance.now() - at > 10_000,
    "our app is not in front": isInFront && !screen().isOurs,
  };
  const reason = Object.keys(reasons).find((name) => reasons[name]);
  if (reason) stop(reason, `${facts} ${screen().text}`);
}

/** The host as the phone sees it, in a process of its own: this one stands still during each adb call. */
const line = fork(process.env.LINE ?? "/tmp/lab/idle/line.mjs");
/** Bytes a second on the way up, 0 for no limit. */
const setSlowUp = (bytes) => new Promise((resolve) => (line.once("message", resolve), line.send(bytes)));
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
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 170_000);
  });

/** Per thread of the app: processor ms, and how often it slept and was woken. */
function threads() {
  const pid = shell(`pidof ${APP} || true`).trim();
  const used = { at: performance.now(), cpu: {}, wakes: {} };
  if (!pid) return used;
  const text = shell(
    `cd /proc/${pid}/task; for t in *; do cat $t/stat; grep ^voluntary $t/status; done 2>/dev/null || true`,
  );
  let name = "";
  for (const line of text.split("\n")) {
    const stat = /^(\d+) \((.*)\) (.*)$/.exec(line);
    if (stat) {
      const fields = stat[3].split(" ");
      name = stat[1] === pid ? "main" : stat[2].replace(/[\d-]+$/, "");
      used.cpu[name] = (used.cpu[name] ?? 0) + (Number(fields[11]) + Number(fields[12])) * 10;
      continue;
    }
    const woken = /^voluntary_ctxt_switches:\s+(\d+)/.exec(line);
    if (woken) used.wakes[name] = (used.wakes[name] ?? 0) + Number(woken[1]);
  }
  return used;
}
const sum = (table) => Object.values(table).reduce((all, value) => all + value, 0);
const results = [];
const save = () => writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1));
const isRecording = (variant) => variant.startsWith("rec");
async function minute(variant, part) {
  guard(true);
  // A paused app may not answer, so its two minutes away are recorded as one.
  const records = isRecording(variant) && !part.startsWith("away");
  if (records) await ask("start");
  shell(`dumpsys gfxinfo ${APP} reset > /dev/null`);
  const before = threads();
  await sleep(MINUTE);
  const after = threads();
  const minutes = (after.at - before.at) / MINUTE;
  const since = (kind) =>
    Object.fromEntries(
      Object.entries(after[kind])
        .map(([name, value]) => [name, Math.round((value - (before[kind][name] ?? 0)) / minutes)])
        .filter(([, value]) => value > 0)
        .sort((a, b) => b[1] - a[1]),
    );
  const row = {
    variant,
    part,
    cpu: since("cpu"),
    wakes: since("wakes"),
    drawn: Number(/Total frames rendered: (\d+)/.exec(shell(`dumpsys gfxinfo ${APP}`))?.[1] ?? 0),
  };
  if (records) row.record = await ask("stop");
  results.push(row);
  console.log(
    `${variant}, ${part}: ${sum(row.cpu)} ms, ${sum(row.wakes)} wakes, ${row.drawn} pictures`,
    JSON.stringify(row.cpu),
  );
  save();
}
/** Ten seconds after a step: what the app uses now, and what moves. */
async function sample(variant, step) {
  await sleep(4000);
  const before = threads();
  await sleep(10_000);
  const after = threads();
  const perMinute = (kind, name) => Math.round(((after[kind][name] ?? 0) - (before[kind][name] ?? 0)) * 6);
  const found = await ask("moving");
  const line = {
    step,
    drawingMs: perMinute("cpu", "RenderThread"),
    drawingWakes: perMinute("wakes", "RenderThread"),
    mainMs: perMinute("cpu", "main"),
    mainWakes: perMinute("wakes", "main"),
    found,
  };
  console.log(variant, JSON.stringify(line, null, 1));
  appendFileSync(`${out}/${variant}-steps.json`, `${JSON.stringify(line)}\n`);
}
/** Which views the app holds, and a trace of what its main and drawing threads do. */
async function look(variant) {
  writeFileSync(`${out}/${variant}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  writeFileSync(`${out}/${variant}-views.txt`, shell("dumpsys activity top"));
  writeFileSync(
    `${out}/${variant}-atrace.txt`,
    shell(`atrace -b 32768 -t 3 -a ${APP} gfx view sched input am res 2>&1`),
  );
  writeFileSync(`${out}/${variant}-gfx.txt`, shell(`dumpsys gfxinfo ${APP}`));
  await sample(variant, "still, after the trace");
}
/** The idle app with every frame loop, with none, and with each one alone. */
async function loops(variant) {
  const keep = (which) => {
    shell("logcat -c");
    shell(`am broadcast -a idle.loops -p ${APP} --es keep ${which}`);
    execFileSync("sleep", ["1"]);
    const said = shell("logcat -d -s IdleLoops:I").split("\n").filter((line) => line.includes("keep="));
    return said.at(-1)?.replace(/^.*?keep=/, "keep=") ?? "nothing said";
  };
  const first = keep("all");
  console.log(variant, first);
  const count = (first.match(/\d+:\d+:\S+/g) ?? []).length;
  const states = ["all", "none", ...Array.from({ length: count }, (_, index) => String(index))];
  for (let round = 0; round < 3; round += 1)
    for (const state of round % 2 ? states.toReversed() : states) {
      const said = keep(state);
      await sleep(3000);
      const before = threads();
      await sleep(30_000);
      const after = threads();
      const per = 60_000 / (after.at - before.at);
      const of = (kind, name) => Math.round(((after[kind][name] ?? 0) - (before[kind][name] ?? 0)) * per);
      const row = {
        variant, state, said,
        all: Math.round((sum(after.cpu) - sum(before.cpu)) * per),
        main: of("cpu", "main"), mainWakes: of("wakes", "main"),
        js: of("cpu", "mqt_v_js"), drawing: of("cpu", "RenderThread"),
      };
      console.log("LOOPS", JSON.stringify(row));
      appendFileSync(`${out}/${variant}-loops.json`, `${JSON.stringify(row)}\n`);
      if (round > 0) continue;
      const trace = shell(`atrace -b 65536 -t 10 -a ${APP} gfx view sched 2>&1`);
      const pid = shell(`pidof ${APP}`).trim();
      console.log("FRAMES", state, trace.split(`B|${pid}|Choreographer#doFrame`).length - 1, "in 10 s");
      writeFileSync(`${out}/${variant}-atrace-${state}.txt`, trace);
    }
  keep("all");
}
/** Taps chats in the sidebar one after the other, as he does, and films it. */
async function switches(variant) {
  const film = execFile("adb", ["shell", "screenrecord", "--time-limit", "90", "/sdcard/switch.mp4"]);
  const filmed = new Promise((resolve) => film.on("exit", resolve));
  const been = new Set();
  // Rows of the list from the top: four never opened, then some of them again.
  for (const [index, place] of [0, 1, 2, 3, 0, 2, 1, 3, 0, 2].entries()) {
    const [menu] = await ask("where", { start: "menu-button" });
    if (!menu) throw new Error("no menu button");
    tap(menu);
    await sleep(index ? 2500 : 6000);
    const rows = (await ask("where", { start: "sidebar-workspace-row-" }))
      .filter((row) => row.x > 0 && row.x < 411 && row.y > 340 && row.y < 780)
      .toSorted((one, other) => one.y - other.y);
    const row = rows[place * 2 + 1];
    if (!row) throw new Error(`only ${rows.length} rows: ${JSON.stringify(rows)}`);
    const took = ask("nextSwitch");
    await sleep(300);
    tap(row);
    const ms = await took;
    results.push({ variant, part: been.has(row.id) ? "switch, been there" : "switch, first visit", ms });
    been.add(row.id);
    console.log(`${variant}, switch ${index} to ${row.id}: ${ms} ms`);
    await sleep(2500);
  }
  await filmed;
  adb("pull", "/sdcard/switch.mp4", `${out}/${variant}-${results.length}.mp4`);
}
const place = async (start) => (await ask("where", { start }))[0] ?? null;
/** On the borrowed phone by swipe: the button sits where messages of other apps drop down. */
const openSidebar = async () =>
  isPhone ? swipe(60, 900, 500, 900, 250) : tap((await ask("spot", { id: "menu-button" })) ?? (await place("menu-button")));
/** Whether the phone's order has typing in it (TYPES=no takes it out). */
const TYPES = process.env.TYPES !== "no";
/**
 * Before words go into the box of the borrowed phone. A keyboard can show a page of its own over the whole chat, a
 * second after the finger: no word goes in there. Words only once the keyboard is up, and the box has moved up from
 * where it was and is ours, twice in a row in the same place.
 */
async function mayType(wasAt, file) {
  intrude("box");
  let who = "";
  let before = null;
  const giveUp = Date.now() + 10_000;
  while (Date.now() < giveUp) {
    await sleep(700);
    const now = await askSoon("spot", { id: "message-input-root" });
    who = whoGets(Math.round(now.x * DENSITY), Math.round((now.y - 12) * DENSITY));
    const isOurs = who.includes(` ${APP}/`);
    if (!isOurs && !/^\S+ InputMethod$/.test(who)) stop("something else lies over our text box, no key", who);
    const isUp = isOurs && now.y < wasAt - 100 && /mInputShown=true/.test(shell("dumpsys input_method"));
    if (isUp && before !== null && Math.abs(now.y - before) < 2) return;
    before = isUp ? now.y : null;
  }
  picture(file);
  // Back only for the keyboard's own window, and press() sends it only while our activity is the front one.
  for (let time = 0; time < 2 && /mInputShown=true/.test(shell("dumpsys input_method")); time += 1) {
    press("input keyevent BACK");
    await sleep(1500);
  }
  throw new Error(`nothing typed: the keyboard is not up under the box, there lies ${who}`);
}
/** What must still work: clocks, animations, gestures, the keyboard, a sheet, scrolling, coming back. */
async function checks(variant, client) {
  const note = (name, value) => {
    results.push({ variant, part: `check: ${name}`, value });
    console.log("CHECK", variant, name, JSON.stringify(value));
    save();
  };
  ghostUntil = 0;
  const shot = (name) => picture(`${variant}-${name}`);
  const drawn = async (run, wait = 1500) => {
    await sleep(4000);
    shell(`dumpsys gfxinfo ${APP} reset > /dev/null`);
    await run();
    await sleep(wait);
    const text = shell(`dumpsys gfxinfo ${APP}`);
    return Number(/Total frames rendered: (\d+)/.exec(text)?.[1] ?? 0);
  };
  const row = async () => {
    const found = (await ask("where", { start: "sidebar-workspace-row-" })).filter(({ x }) => x > 0 && x < WIDTH / DENSITY);
    return found.length;
  };
  const step = async (name, run) => {
    try {
      note(name, await run());
    } catch (error) {
      note(name, `FAILED ${error.message.slice(0, 300)}`);
    }
    shot(name.replace(/\W+/g, "-"));
  };
  if (!isPhone) shell("settings put secure show_ime_with_hard_keyboard 1");
  await step("words while idle", async () => {
    const times = [];
    for (let count = 0; count < 5; count += 1) {
      await sleep(8000);
      const words = `NEWS${Date.now()}`;
      const seen = ask("shown", { words });
      const at = phoneClock();
      await client.sendAgentMessage(home.agentId, `${words}: emit 1 coalesced agent stream updates`);
      const shownAt = await seen;
      times.push(shownAt ? shownAt - at : "never");
    }
    return times;
  });
  await step("clocks", () => ask("clocks"));
  await step("animations", () => ask("animations"));
  await step("sidebar by button", async () => {
    const before = await row();
    const pictures = await drawn(openSidebar);
    return { before, open: await row(), pictures };
  });
  await step("sidebar closed by swipe", async () => {
    const pictures = await drawn(async () => swipe(440, 900, 40, 900, 250));
    return { open: await row(), pictures };
  });
  await step("sidebar opened by a slow drag", async () => {
    const pictures = await drawn(async () => swipe(60, 900, 500, 900, 900));
    return { open: await row(), pictures };
  });
  await step("sidebar closed again", async () => {
    await drawn(async () => swipe(440, 900, 40, 900, 250));
    return { open: await row() };
  });
  await step("sheet", async () => {
    const button = await place("message-input-attach-button");
    const pictures = await drawn(async () => tap(button));
    const menu = await place("message-input-attachment-menu");
    shot("sheet-open");
    press("input keyevent BACK");
    await sleep(1500);
    return { open: menu, pictures, after: await place("message-input-attachment-menu") };
  });
  const keyboard = () => /mInputShown=true/.test(shell("dumpsys input_method"));
  if (TYPES || !isPhone) await step("keyboard", async () => {
    const before = await place("message-input-root");
    const pictures = await drawn(async () => tap({ x: before.x, y: before.y - 12 }), 3000);
    const shown = keyboard();
    const up = await place("message-input-root");
    if (isPhone) await mayType(before.y, `${variant}-keyboard-covered`);
    type("idleframes");
    await sleep(1500);
    shot("keyboard-open");
    press("input keyevent BACK");
    await sleep(2500);
    const down = await place("message-input-root");
    return { shown, movedUp: Math.round(before.y - up.y), back: Math.round(before.y - down.y), hidden: !keyboard(), pictures };
  });
  await step("scroll", async () => {
    shot("scroll-before");
    const pictures = await drawn(async () => {
      for (let count = 0; count < 3; count += 1) swipe(270, 500, 270, 900, 120);
    });
    return { pictures };
  });
  await step("back after 40 s away", async () => {
    away();
    await sleep(isPhone ? 10_000 : 40_000);
    if (isPhone) wake();
    open();
    await sleep(3000);
    staysLit = isPhone;
    return { clocks: await ask("clocks"), animations: await ask("animations") };
  });
  await step("sidebar after coming back", async () => {
    // Android brings the keyboard back with the app, and that is another app's window.
    if (keyboard()) press("input keyevent BACK");
    await sleep(1500);
    const pictures = await drawn(openSidebar);
    const opened = await row();
    await drawn(async () => swipe(440, 900, 40, 900, 250));
    return { opened, closed: await row(), pictures };
  });
}
/** Asks again until the app answers: it may still be starting or waking. */
async function askSoon(name, args, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const value = await Promise.race([ask(name, args), sleep(3000).then(() => "late")]);
      if (value !== "late" && value !== null) return value;
    } catch {
      // The old connection of an ended app.
    }
    await sleep(100);
  }
  return null;
}
/** A picture of noise, 4.5 MB that nothing makes smaller. */
function noise() {
  const [width, height] = [1200, 1250];
  const rows = randomFillSync(Buffer.alloc(height * (1 + width * 3)));
  for (let y = 0; y < height; y += 1) rows[y * (1 + width * 3)] = 0;
  writeFileSync("/tmp/photo.png", png(width, height, 2, rows, 0));
  const files = `/data/data/${APP}/files`;
  shell(`mkdir -p ${files}; chmod 777 ${files}`);
  adb("push", "/tmp/photo.png", `${files}/lab-photo.png`);
  shell(`chmod 666 ${files}/lab-photo.png`);
  return `file://${files}/lab-photo.png`;
}
/** The freeze the review found: a held frame that scrolls, while JavaScript moves the sidebar. */
async function clash(variant) {
  const times = 12;
  await askSoon("front", {});
  const answer = ask("clash", { times }).catch((error) => `FAILED ${error.message}`);
  await sleep(1000);
  shell(`am broadcast -a frame.hold --ei times ${times} --ei ms 300 > /dev/null`);
  // If it never comes back, what stood on the screen before is all there is to see.
  const result = await Promise.race([answer, sleep(90_000).then(() => "FROZEN")]);
  results.push({ variant, part: "clash", result });
  console.log("CLASH", variant, JSON.stringify(result), shell("logcat -d -s IdleLoops | grep -c hold || true").trim(), "frames held");
  writeFileSync(`${out}/${variant}-clash.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  if (result === "FROZEN") {
    // Where each thread stands.
    shell(`kill -3 $(pidof ${APP})`);
    await sleep(6000);
    writeFileSync(`${out}/${variant}-clash-threads.txt`, shell("cat $(ls -t /data/anr/* | head -1)"));
    shell(`am force-stop ${APP}`);
    await sleep(2000);
    open();
    await askSoon("front", {});
    await sleep(8000);
  }
  save();
  return result;
}
/** Long away, screen off, and taps on a push; after each he types at once and sends. */
async function returns(variant, client, onlyBuilt = false) {
  const saved = `/data/data/${APP}/shared_prefs/paseo-ready-at-push.xml`;
  const pid = () => shell(`pidof ${APP} || true`).trim();
  const shot = (name) => picture(`${variant}-${name}`);
  const newMessage = async (chat) => {
    const words = `NEWS${Date.now()}`;
    await client.sendAgentMessage(chat.agentId, `${words}: emit 1 coalesced agent stream updates`);
    await client.waitForFinish(chat.agentId, 60_000);
    return words;
  };
  const push = (chat, reason) => ({ serverId, workspaceId: chat.workspaceId, agentId: chat.agentId, reason });
  const tapPush = (chat, reason) => {
    mayEnter();
    shell(
      `am start -n ${APP}/.MainActivity --es google.message_id lab-${Date.now()} --es body '${JSON.stringify(push(chat, reason))}' > /dev/null`,
    );
  };
  const end = async () => {
    away();
    await sleep(4000);
    shell(`am kill ${APP}`);
    await sleep(2000);
    if (pid()) throw new Error("the app is still there");
  };
  /** The app's process when its screen went dark. */
  let ran = "";
  /** From the way back in: the chat with its news, words typed and sent, the sidebar, an animation. */
  const step = async (name, chat, words, enter, hasClocks = true) => {
    const row = { variant, part: `return: ${name}` };
    ghostUntil = 0;
    // The first answer of a phone that slept for ten minutes may be slow: that is no fault.
    if (isPhone) shell("true");
    guard();
    if (name.startsWith("screen off")) row.appStayed = ran !== "" && ran === pid();
    if (isPhone && !name.startsWith("screen off")) wake();
    try {
      let at = phoneClock();
      // With a real lock the time counts from the moment he opened it.
      at = (await enter()) ?? at;
      const front = async () => {
        const giveUp = Date.now() + 60_000;
        while (Date.now() < giveUp) {
          if (String(await askSoon("front", {}, 5000)).includes(chat.workspaceId)) return true;
          await sleep(100);
        }
        return false;
      };
      row.rightChat = await front();
      mustBeOurs();
      staysLit = isPhone;
      const seen = await askSoon("shown", { words }, 40_000);
      row.newsMs = seen ? seen - at : "never";
      if (isHisTurn) await hisTurnOver();
      if (name.includes("built before")) {
        // React had the words before the tap; what counts is when the black launch mark is gone from the middle.
        const isMark = () => {
          const raw = execFileSync("adb", ["exec-out", "screencap"], { maxBuffer: 1 << 26 });
          const at = raw.length - WIDTH * HEIGHT * 4 + (HEIGHT / 2 * WIDTH + WIDTH / 2) * 4;
          return raw[at] < 60 && raw[at + 1] < 60 && raw[at + 2] < 60;
        };
        while (isMark() && phoneClock() - at < 30_000);
        row.seenMs = phoneClock() - at;
        await sleep(500);
      }
      shot(`${name.replace(/\W+/g, "-")}-back`);
      const write = async () => {
        const box = await askSoon("spot", { id: "message-input-root" });
        tap({ x: box.x, y: box.y - 12 });
        await sleep(600);
        if (isPhone) await mayType(box.y, `${name.replace(/\W+/g, "-")}-covered`);
        const typed = `TYPED${Date.now()}`;
        type(`${typed}:%semit%s1%scoalesced%sagent%sstream%supdates`);
        const send = await askSoon("spot", { label: "Send message" }, 15_000);
        if (!send) throw new Error("no send button after typing");
        row.keyboard = /mInputShown=true/.test(shell("dumpsys input_method"));
        shot(`${name.replace(/\W+/g, "-")}-typed`);
        const sentAt = phoneClock();
        const own = ask("shown", { words: typed });
        tap(send);
        const shownAt = await own;
        row.sentMs = shownAt ? shownAt - sentAt : "never";
        // The words stand in the box as well: only the host knows that they were sent.
        row.arrived = false;
        while (!row.arrived && phoneClock() - sentAt < 30_000) {
          const timeline = await client.fetchAgentTimeline(chat.agentId, { limit: 20 }).catch(String);
          row.arrived = JSON.stringify(timeline).includes(typed);
          if (!row.arrived) await sleep(100);
        }
        row.arrivedMs = phoneClock() - sentAt;
        await sleep(1000);
        // What stands in Android's own views, not what React believes.
        // Not on the borrowed phone: the dump leaves a file there and stops its helper apps for a moment.
        if (!isPhone) {
          const views = shell("rm -f /sdcard/u.xml; uiautomator dump /sdcard/u.xml 2>&1; cat /sdcard/u.xml || true")
            .split("<node ")
            .filter((node) => node.includes(typed));
          if (views.length === 0) row.noDump = true;
          row.onScreen = views.some((node) => !node.includes("EditText"));
          row.boxIsEmpty = !views.some((node) => node.includes("EditText"));
        }
        shot(`${name.replace(/\W+/g, "-")}-sent`);
        if (/mInputShown=true/.test(shell("dumpsys input_method"))) press("input keyevent BACK");
        await sleep(1500);
        if (process.env.GHOST) ghostUntil = performance.now() + (ghosts++ % 2 === 0 ? 5000 : 1e9);
      };
      if (!isPhone) await write();
      else if (TYPES) await write().catch((error) => (row.notTyped = error.message.slice(0, 300)));
      const rows = async () =>
        (await ask("where", { start: "sidebar-workspace-row-" })).filter(({ x }) => x > 0 && x < WIDTH / DENSITY).length;
      const sidebar = async () => {
        await openSidebar();
        await sleep(1500);
        row.sidebar = [await rows()];
        swipe(440, 900, 40, 900, 250);
        await sleep(1500);
        row.sidebar.push(await rows());
      };
      if (!isPhone) await sidebar();
      else await sidebar().catch((error) => (row.notSwiped = error.message.slice(0, 300)));
      if (hasClocks) {
        row.clocks = await ask("clocks");
        row.animations = await ask("animations");
      }
    } catch (error) {
      row.failed = error.message.slice(0, 300);
    }
    shot(name.replace(/\W+/g, "-"));
    results.push(row);
    console.log("RETURN", variant, name, JSON.stringify(row));
    save();
    return row;
  };
  const isSoon = (ms, most) => typeof ms === "number" && ms <= most;
  /** What was wrong in one way back, and what was not measured. */
  const judge = (row) => {
    const late = Object.entries({ ...row.clocks, ...row.animations })
      .filter(([, value]) => value !== true && !isSoon(value, 1000))
      .map(([name]) => name);
    const faults = {
      "not the right chat": !row.rightChat,
      "news later than 15 s": !isSoon(row.newsMs, 15_000),
      "typed words not shown within 3 s": !row.notTyped && !isSoon(row.sentMs, 3000),
      "typed words did not reach the host": !row.notTyped && !row.arrived,
      "the sidebar did not open and close": !row.notSwiped && !(row.sidebar?.[0] > 0 && row.sidebar[1] === 0),
      [`late: ${late.join(", ")}`]: late.length > 0,
      [`failed: ${row.failed}`]: Boolean(row.failed),
    };
    return { bad: Object.keys(faults).filter((name) => faults[name]), open: [row.notTyped, row.notSwiped].filter(Boolean) };
  };
  /** The screen goes dark by this script's own key with our app in front, for each time; news comes meanwhile. */
  const screenOff = async (chats, hasClocks) => {
    const judged = [];
    for (const [index, seconds] of WAITS.entries()) {
      const left = Number(process.env.UNTIL) - Date.now() / 1000;
      if (left < seconds + 120) {
        console.log("NO TIME for", seconds, "s, left", Math.round(left));
        break;
      }
      const chat = chats[index % chats.length];
      await show(chat);
      ran = pid();
      staysLit = false;
      press("input keyevent SLEEP");
      console.log("DARK for", seconds, "s", new Date().toISOString());
      const words = await news(chat, seconds * 1000);
      const row = await step(`screen off ${seconds} s`, chat, words, isSecure ? hisUnlock : wakeOwn, hasClocks || seconds === WAITS.at(-1));
      judged.push({ seconds, ...judge(row) });
    }
    return judged;
  };
  const show = async (chat) => {
    await askSoon("front", {});
    await ask("go", { serverId, workspaceId: chat.workspaceId });
    await sleep(5000);
  };
  const readyLog = () => {
    const xml = shell(`cat ${saved} 2>/dev/null || true`);
    const list = JSON.parse((/name="log">([^<]*)</.exec(xml)?.[1] ?? "[]").replaceAll("&quot;", '"'));
    const { outcome, workedMs, cpuMs, opened, used } = list.at(-1) ?? {};
    console.log("READY", variant, JSON.stringify({ outcome, workedMs, cpuMs, opened, used }));
  };
  const [a, b, c] = [made[8], made[9], made[10]];
  const news = async (chat, wait) => {
    await sleep(wait);
    return newMessage(chat);
  };

  if (DECIDES) {
    if (!isSecure && !mayWake()) return void console.log("VERDICT NOT DECIDED: the wake key is not agreed");
    const judged = await screenOff([a, c, b], false);
    for (const { seconds, bad, open } of judged)
      console.log(`WAY BACK after ${seconds} s:`, bad.length ? `BAD ${bad.join("; ")}` : open.length ? `NOT MEASURED ${open.join("; ")}` : "GOOD");
    const isWhole = judged.length === WAITS.length && judged.every(({ open }) => open.length === 0);
    console.log("VERDICT", judged.some(({ bad }) => bad.length) ? "BAD" : isWhole ? "GOOD" : "NOT DECIDED");
    return;
  }
  for (const seconds of onlyBuilt || isPhone ? [] : [15, 120]) {
    await show(home);
    staysLit = false;
    press("input keyevent SLEEP");
    const words = await news(home, seconds * 1000);
    await step(`screen off ${seconds} s`, home, words, wake);
  }
  for (const chat of onlyBuilt ? [] : [a, b]) {
    await show(home);
    away();
    const words = await news(chat, isPhone ? 8_000 : 20_000);
    await step(`push tap warm ${chat === a ? 1 : 2}`, chat, words, () => tapPush(chat, "finished"));
  }
  for (const chat of onlyBuilt ? [] : [c, a]) {
    await show(home);
    await end();
    const words = await newMessage(chat);
    await step(`push tap cold ${chat === c ? 1 : 2}`, chat, words, () => tapPush(chat, "finished"));
  }
  for (const [index, chat] of (isPhone ? [] : onlyBuilt ? [b, c, a, b, c] : [b, c]).entries()) {
    await show(home);
    await sleep(6000);
    // The app builds a chat only when a notification stands there: it plans one, and is closed when it comes.
    await ask("noteSoon", { seconds: 30, title: `LAB NOTE ${index}` });
    await end();
    shell(`rm -f ${saved}`);
    const words = await newMessage(chat);
    if (pid()) throw new Error("the app runs again before the notification");
    shell(
      `for i in $(seq 900); do dumpsys notification --noredact | grep -q "LAB NOTE ${index}" && break; sleep 0.1; done; am broadcast -a com.google.android.c2dm.intent.RECEIVE -n ${APP}/sh.paseo.readyatpush.PushReceiver --es body '${JSON.stringify(push(chat, "permission"))}' > /dev/null`,
    );
    await sleep(25_000);
    console.log("BUILT", variant, Boolean(pid()));
    readyLog();
    await step(`push tap, built before ${index + 1}`, chat, words, () => tapPush(chat, "question"));
    readyLog();
  }
  if (onlyBuilt) return;
  if (!isPhone) {
  // A dialog above the app: it is paused, and still to be seen.
  await show(home);
  shell("am start -a android.settings.panel.action.VOLUME > /dev/null");
  let latest = await news(home, 15_000);
  await sleep(3000);
  shot("dialog-above");
  await step("dialog above closed", home, latest, () => press("input keyevent BACK"));
  // Turned, news while it is, and turned back.
  await show(home);
  shell("settings put system accelerometer_rotation 0; settings put system user_rotation 1");
  await sleep(3000);
  latest = await news(home, 5000);
  console.log("TURNED", variant, await askSoon("shown", { words: latest }, 20_000), JSON.stringify(await ask("clocks")));
  shot("turned");
  await step("turned back", home, latest, () => shell("settings put system user_rotation 0; sleep 1"));
  // A photo on a slow line, and he leaves at once: it goes out while the app is away.
  for (const time of [1, 2]) {
    await show(home);
    const text = `PHOTO${Date.now()}`;
    await setSlowUp(150_000);
    await ask("sendPhoto", { serverId, agentId: b.agentId, uri: noise(), text: `${text}: emit 1 coalesced agent stream updates` });
    await sleep(1500);
    away();
    const leftAt = Date.now();
    let arrivedMs = "never";
    while (arrivedMs === "never" && Date.now() - leftAt < 120_000) {
      await sleep(1000);
      const timeline = await client.fetchAgentTimeline(b.agentId, { limit: 20 }).catch((error) => String(error));
      if (JSON.stringify(timeline).includes(text)) arrivedMs = Date.now() - leftAt;
    }
    await setSlowUp(0);
    console.log("PHOTO", variant, time, JSON.stringify({ arrivedMs }));
    results.push({ variant, part: "photo sent while away", arrivedMs });
    await sleep(15_000);
    await step(`photo sent while away ${time}`, b, text, () => tapPush(b, "finished"));
    console.log("PHOTO", variant, time, JSON.stringify(await ask("photo")));
  }
  }
  // On the borrowed phone the long wait comes last, in another chat: the checks leave this one scrolled up.
  const waiting = home;
  if (isPhone) {
    await show(home);
    await checks(variant, client);
    console.log("MAY WAKE", mayWake());
    if (isSecure || mayWake()) await screenOff([a, c, b], true);
    return;
  }
  await show(waiting);
  away();
  const words = await news(waiting, 600_000);
  await step("10 minutes away", waiting, words, () => open());
}
const open = () => {
  mayEnter();
  shell(`am start -n ${APP}/.MainActivity > /dev/null`);
};
const away = () => {
  // From here the screen stays lit for its own 30 s, counted from this Shift.
  if (staysLit) keepLit();
  staysLit = false;
  press("input keyevent HOME");
};
const phoneClock = () => Number(shell("date +%s%3N"));

function countFrames(variant) {
  const trace = shell(`atrace -b 65536 -t 10 -a ${APP} gfx view sched 2>&1`);
  const frames = trace.split(`B|${shell(`pidof ${APP}`).trim()}|Choreographer#doFrame`).length - 1;
  results.push({ variant, part: "frames in 10 idle seconds", value: frames });
  console.log("FRAMES", variant, frames, "in 10 s");
  writeFileSync(`${out}/${variant}-atrace-idle.txt`, trace);
}
async function session(variant, client) {
  const go = ({ workspaceId }) => ask("go", { serverId, workspaceId });
  const write = (chats) =>
    Promise.all(
      chats.map(({ agentId }) => client.sendAgentMessage(agentId, "Keep going until I stop you.")),
    );
  const stopChats = (chats) =>
    Promise.all(chats.map(({ agentId }) => client.cancelAgent(agentId).catch(() => {})));

  staysLit = false;
  if (isSecure) await ready();
  mayEnter();
  shell(`pm uninstall ${APP} || true`);
  const file = `${process.env.APKS ?? "/tmp/apk"}/${variant}.apk`;
  if (isPhone) await installOnPhone(file);
  else adb("install", "-g", file);
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", "tcp:6813");
  const hello = new Promise((resolve) => {
    onHello = resolve;
  });
  if (isPhone) await ready();
  open();
  const isThere = Promise.race([hello, sleep(90_000)]);
  if (!(await (isPhone ? mindPlay(isThere) : isThere))) throw new Error("the app never said hello");
  isStarting = false;
  staysLit = isPhone;
  if (isPhone) {
    // Another Android may write its windows down differently: better known now than after ten minutes.
    mustBeOurs();
    const who = whoGets(WIDTH >> 1, HEIGHT >> 1);
    console.log("A finger would go to", who);
    if (who.startsWith("nobody")) stop("cannot read who gets a finger on this phone");
  }
  await sleep(4000);
  await ask("addHost", { serverId, endpoint: "localhost:6812" });
  await sleep(8000);
  if (variant.startsWith("switch")) {
    await go(home);
    await sleep(5000);
    return switches(variant);
  }
  const looks = variant.startsWith("look");
  if (looks) await sample(variant, "host added");
  // A few chats he has read, then the one he stays in.
  for (const chat of DECIDES ? [made[7], streams[0], home] : [made[7], made[11], streams[1], streams[2], streams[0], home]) {
    await go(chat);
    await sleep(5000);
    if (looks) await sample(variant, `opened chat ${chat.workspaceId}`);
  }
  if (looks) return look(variant);
  if (variant.startsWith("loops")) return loops(variant);
  if (isPhone) {
    if (process.env.INTRUDER === "finger") {
      // The emulator's own finger, not adb's: it comes through the screen like a real one.
      console.log("INTRUDER", new Date().toISOString(), "finger");
      adb("emu", "event", "mouse", "500", "1500", "0", "1");
      await sleep(10_000);
    }
    if (process.env.INTRUDER === "idle") {
      console.log("INTRUDER", new Date().toISOString(), "idle");
      shell(OTHER);
      await sleep(40_000);
    }
    if (process.env.INTRUDER || DECIDES) return returns(variant, client);
    await sleep(20_000);
    for (let time = 0; time < 3; time += 1) await minute(variant, "in front, idle");
    if (variant === "before") return;
    return returns(variant, client);
  }
  if (process.env.PART === "send") {
    // How long his message takes to the host: over the lab's in-between line, and without it.
    for (const way of ["in between", "direct", "in between", "direct"]) {
      shell(`am force-stop ${APP}`);
      adb("reverse", "tcp:6812", way === "direct" ? "tcp:6812" : "tcp:6813");
      await sleep(2000);
      open();
      await askSoon("front", {}, 60_000);
      await sleep(5000);
      await ask("go", { serverId, workspaceId: home.workspaceId });
      await sleep(6000);
      console.log("WATCH", await ask("watchSends", { serverId }));
      for (let time = 0; time < 3; time += 1) {
        const box = await askSoon("spot", { id: "message-input-root" });
        tap({ x: box.x, y: box.y - 12 });
        await sleep(800);
        const typed = `TYPED${Date.now()}`;
        type(`${typed}:%semit%s1%scoalesced%sagent%sstream%supdates`);
        const send = await askSoon("spot", { label: "Send message" }, 15_000);
        await ask("sendLog");
        const at = Date.now();
        const phoneAt = phoneClock();
        tap(send);
        let arrivedMs = "never";
        while (arrivedMs === "never" && Date.now() - at < 30_000) {
          const timeline = await client.fetchAgentTimeline(home.agentId, { limit: 20 }).catch(String);
          if (JSON.stringify(timeline).includes(typed)) arrivedMs = Date.now() - at;
          else await sleep(100);
        }
        await sleep(2000);
        const log = (await ask("sendLog")).map(([when, ...words]) => [Math.round(when - phoneAt), ...words].join(" "));
        console.log("SEND", variant, way, time, arrivedMs, "ms", JSON.stringify(log));
        results.push({ variant, part: `send, ${way}`, arrivedMs });
        if (/mInputShown=true/.test(shell("dumpsys input_method"))) press("input keyevent BACK");
        await sleep(3000);
      }
    }
    save();
    return;
  }
  if (process.env.PART === "dump") {
    // Why Android's own dump of the views works on one build and not on the other.
    for (let time = 0; time < 4; time += 1) {
      await sleep(8000);
      if (time === 2) {
        const box = await askSoon("spot", { id: "message-input-root" });
        tap({ x: box.x, y: box.y - 12 });
        await sleep(3000);
      }
      const said = shell("rm -f /sdcard/u.xml; time uiautomator dump /sdcard/u.xml 2>&1; ls -la /sdcard/u.xml 2>&1 || true");
      console.log("DUMP", variant, time, said.replace(/\s+/g, " "));
      console.log("EVENTS", variant, time, shell("timeout 10 uiautomator events 2>&1 | cut -c1-330 | head -60 || true"));
    }
    writeFileSync(`${out}/${variant}-logcat.txt`, shell("logcat -d -t 4000"));
    return;
  }
  if (process.env.PART === "built") return returns(variant, client, true);
  if (process.env.PART) {
    const result = await clash(variant);
    if (process.env.PART === "clash") return;
    if (result === "FROZEN") throw new Error("frozen");
    await sleep(20_000);
    await minute(variant, "in front, idle");
    await minute(variant, "in front, idle");
    await returns(variant, client);
    return checks(variant, client);
  }
  await sleep(20_000);
  writeFileSync(`${out}/${variant}.png`, execFileSync("adb", ["exec-out", "screencap", "-p"]));
  await minute(variant, "in front, idle");
  countFrames(variant);

  const others = [streams[1], streams[2]];
  await write(others);
  await sleep(5000);
  await minute(variant, "in front, 2 write elsewhere");
  if (isRecording(variant)) await ask("start");
  away();
  await minute(variant, "away, minute 1, 2 write");
  await minute(variant, "away, minute 2, 2 write");
  await stopChats(others);
  if (isRecording(variant)) {
    open();
    await sleep(3000);
    results.push({ variant, part: "away for both minutes and 3 s back", record: await ask("stop") });
    away();
    await sleep(1000);
  }
  open();
  await sleep(6000);
  away();
  await minute(variant, "away, minute 1, nobody writes");
  await minute(variant, "away, minute 2, nobody writes");

  // Coming back: how long until the words of meanwhile stand there.
  for (let time = 0; time < 8; time += 1) {
    open();
    await sleep(5000);
    away();
    await sleep(time % 2 ? 3000 : 16_000);
    const words = `NEWS${Date.now()}`;
    await client.sendAgentMessage(home.agentId, `${words}: emit 1 coalesced agent stream updates`);
    await client.waitForFinish(home.agentId, 60_000);
    await sleep(500);
    const at = phoneClock();
    open();
    const seen = await ask("shown", { words });
    const part = time % 2 ? "back after 3 s" : "back after 16 s";
    results.push({ variant, part, ms: seen && seen - at });
    console.log(`${variant}, ${part}: ${seen && seen - at} ms`);
  }
  await switches(variant).catch((error) => console.log(variant, "SWITCHES FAILED", error.stack));
  await sleep(4000);
  await minute(variant, "in front, idle, sidebar seen");
  await go(streams[0]);
  await sleep(4000);
  await write([streams[0]]);
  await sleep(5000);
  await minute(variant, "in front, the open chat writes");
  await stopChats([streams[0]]);
  await go(home);
  await sleep(10_000);
  await checks(variant, client);
}

const client = new DaemonClient({
  url: "ws://127.0.0.1:6812/ws",
  clientId: "idle-lab",
  clientType: "cli",
  appVersion: "0.99.0",
});
await client.connect();
if (isPhone) await watchPhone();
for (let round = 0; round < Number(rounds); round += 1) {
  for (const variant of round % 2 ? variants.toReversed() : variants) {
    if (round > 0 && isRecording(variant)) continue;
    await session(variant, client).catch((error) =>
      console.log(variant, "SESSION FAILED", error.stack),
    );
    save();
  }
}

const median = (list) => list.toSorted((a, b) => a - b)[list.length >> 1];
const lines = [
  "Processor ms per minute of the Android app on the emulator (60000 = one core fully busy).",
  "",
  "| part | build | n | all | JS thread | main thread | drawing | wakes/min | pictures |",
  "|---|---|---|---|---|---|---|---|---|",
];
const measured = results.filter((row) => row.cpu);
for (const part of new Set(measured.map((row) => row.part)))
  for (const variant of variants) {
    const rows = measured.filter((row) => row.part === part && row.variant === variant);
    if (rows.length === 0) continue;
    const of = (read) => median(rows.map((row) => read(row) ?? 0));
    const cells = [
      of((row) => sum(row.cpu)),
      of((row) => row.cpu.mqt_v_js ?? row.cpu.mqt_js),
      of((row) => row.cpu.main),
      of((row) => row.cpu.RenderThread),
      of((row) => sum(row.wakes)),
      of((row) => row.drawn),
    ];
    lines.push(`| ${part} | ${variant} | ${rows.length} | ${cells.join(" | ")} |`);
  }
lines.push("", "| coming back | build | n | median ms | slowest |", "|---|---|---|---|---|");
for (const part of ["back after 3 s", "back after 16 s", "switch, first visit", "switch, been there"])
  for (const variant of variants) {
    const times = results
      .filter((row) => row.part === part && row.variant === variant)
      .map((row) => row.ms ?? 40_000);
    if (times.length > 0)
      lines.push(
        `| ${part} | ${variant} | ${times.length} | ${median(times)} | ${Math.max(...times)} |`,
      );
  }
writeFileSync(`${out}/table.md`, `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
process.exit(0);
