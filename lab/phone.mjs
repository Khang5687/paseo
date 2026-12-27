// Lab only. What a hand does on the emulator: raw touches on the glass, and Gboard's keys.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const OUT = "/tmp/out";
export const adb = (...args) =>
  execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26, timeout: 120_000 });
export const shell = (command) => adb("shell", command);
export const picture = (name) =>
  writeFileSync(
    `${OUT}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );
export const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");

/** Where the word is that the keyboard still holds as unfinished, or null: Android's own answer. */
export function unfinished() {
  const found = [...shell("dumpsys input_method").matchAll(/mCursorCandStart=(-?\d+) mCursorCandEnd=(-?\d+)/g)];
  return found.map(([, from, to]) => [Number(from), Number(to)]).find(([from, to]) => to > from) ?? null;
}

export function nodes(flags = "") {
  // It gives up on a screen that keeps moving, and the last answer would stay.
  shell(`rm -f /sdcard/ui.xml; for i in 1 2 3 4 5 6; do uiautomator dump ${flags} /sdcard/ui.xml > /dev/null 2>&1; [ -f /sdcard/ui.xml ] && break; done`);
  const xml = shell("cat /sdcard/ui.xml");
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const of = (name) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "";
    const [x1, y1, x2, y2] = of("bounds").match(/-?\d+/g).map(Number);
    const at = { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) };
    return {
      id: of("resource-id"), says: of("content-desc"), text: of("text"), hint: of("hint"),
      cls: of("class"), pkg: of("package"), focused: of("focused") === "true", x1, y1, x2, y2, ...at,
    };
  });
}

let glass = null;
let finger = 1;
/** Finds the touch panel of the shown screen: the one that opens the keyboard on `field`. */
export async function findGlass(field) {
  const listed = shell("getevent -lp");
  const panels = listed
    .split("add device")
    .filter((d) => /multi_touch|touch/i.test(d) && d.includes("ABS_MT_POSITION_X"))
    .map((d) => ({
      path: d.match(/\/dev\/input\/event\d+/)[0],
      name: d.match(/name:\s+"([^"]*)"/)?.[1],
      maxX: Number(d.match(/ABS_MT_POSITION_X.*?max (\d+)/)[1]),
      maxY: Number(d.match(/ABS_MT_POSITION_Y.*?max (\d+)/)[1]),
    }))
    .sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name));
  console.log("panels", JSON.stringify(panels));
  for (const panel of panels) {
    glass = panel;
    touch([{ at: field, down: 0, up: 60 }]);
    await sleep(2500);
    if (keyboardUp()) return console.log("the glass is", panel.path, panel.name);
  }
  throw new Error("no panel opened the keyboard");
}
/**
 * Taps written straight to the touch panel by one program on the phone (taps.c), so the app gets
 * them as from a finger, also while it is busy. `down` and `up` are ms from the start. Returns
 * the real ms of each press and release.
 */
/** `meanwhile` runs on the phone from the same moment on. */
export function touch(taps, meanwhile) {
  const steps = taps.flatMap(({ at, down, up }) => {
    // The 1080x2376 picture sits in the middle of the 1080x2400 panel.
    const x = Math.round((at.x / 1080) * glass.maxX);
    const y = Math.round(((at.y + 12) / 2400) * glass.maxY);
    return [`${down},D,${x},${y},${finger++}`, `${up},U`];
  });
  const both = meanwhile ? `(${meanwhile}) & ` : "";
  return shell(`${both}/data/local/tmp/taps ${glass.path} ${steps.join(" ")}${both && "; wait"}`).trim().split("\n").map(Number);
}

/** One finger over these places without lifting; then a tap at `tap.at`, `tap.behind` ms later. */
export function swipe(places, tap) {
  const on = (at) => `${Math.round((at.x / 1080) * glass.maxX)},${Math.round(((at.y + 12) / 2400) * glass.maxY)}`;
  const id = finger++;
  const steps = [];
  let ms = 0;
  for (let i = 0; i < places.length - 1; i += 1)
    for (let part = 0; part < 8; part += 1, ms += 14) {
      const x = places[i].x + ((places[i + 1].x - places[i].x) * part) / 8;
      const y = places[i].y + ((places[i + 1].y - places[i].y) * part) / 8;
      steps.push(`${ms},D,${on({ x, y })},${id}`);
    }
  steps.push(`${ms},D,${on(places.at(-1))},${id}`, `${ms + 15},U`);
  if (tap) {
    const at = ms + 15 + tap.behind;
    steps.push(`${at},D,${on(tap.at)},${finger++}`, `${at + 30},U`);
  }
  shell(`/data/local/tmp/taps ${glass.path} ${steps.join(" ")}`);
}

const row = (letters, first, last, y) =>
  [...letters].map((letter, i) => [
    letter,
    { x: Math.round(first + ((last - first) * i) / (letters.length - 1)), y },
  ]);
let keys = new Map([
  ...row("qwertyuiop", 59, 1021, 1680),
  ...row("asdfghjkl", 112, 968, 1834),
  ...row("zxcvbnm", 218, 860, 1984),
  [" ", { x: 536, y: 2138 }],
]);
/** Gboard's own word on where its keys are, when it gives one. */
export function readKeys() {
  const found = nodes("--windows").filter((n) => n.pkg.includes("inputmethod"));
  writeFileSync(`${OUT}/keys.json`, JSON.stringify(found, null, 1));
  const seen = new Map(
    found.filter((n) => /^[a-z]$/i.test(n.says || n.text)).map((n) => [(n.says || n.text).toLowerCase(), n]),
  );
  console.log("keys Gboard names:", [...seen.keys()].join(""));
  if (seen.size >= 26) keys = new Map([...keys, ...seen]);
}
/** The drawn keys of these letters as touches, the first one `from` ms after the start. */
export const keysAt = (letters, gap = 110, from = 0) =>
  [...letters].map((letter, i) => ({
    at: keys.get(letter), down: from + i * gap, up: from + i * gap + 45,
  }));
/** Types on the drawn keys, so the last word stays unfinished. */
export const press = (letters, gap) => touch(keysAt(letters, gap));
export { sleep };
