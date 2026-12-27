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

export function nodes(flags = "") {
  shell(`uiautomator dump ${flags} /sdcard/ui.xml > /dev/null 2>&1 || true`);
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

const TYPE = { SYN: 0, KEY: 1, ABS: 3 };
const pack = (events) => {
  const bytes = Buffer.alloc(24 * events.length);
  events.forEach(([type, code, value], i) => {
    bytes.writeUInt16LE(type, 24 * i + 16);
    bytes.writeUInt16LE(code, 24 * i + 18);
    bytes.writeInt32LE(value, 24 * i + 20);
  });
  return bytes;
};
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
 * Taps written straight to the touch panel by one script on the phone, so the app gets them as
 * from a finger, also while it is busy. `down` and `up` are ms from the start. Returns the real
 * ms of each press and release.
 */
export function touch(taps) {
  const lines = [];
  let clock = 0;
  const wait = (until) => {
    // Starting `cat` and `sleep` takes some ms of its own.
    const left = until - clock - 5;
    if (left > 2) lines.push(`sleep ${(left / 1000).toFixed(3)}`);
    clock = until;
  };
  taps.forEach(({ at, down, up }, i) => {
    // The 1080x2376 picture sits in the middle of the 1080x2400 panel.
    const x = Math.round((at.x / 1080) * glass.maxX);
    const y = Math.round(((at.y + 12) / 2400) * glass.maxY);
    const dir = "/tmp/touch";
    execFileSync("mkdir", ["-p", dir]);
    writeFileSync(`${dir}/${i}d`, pack([
      [TYPE.ABS, 47, 0], [TYPE.ABS, 57, finger++], [TYPE.ABS, 53, x], [TYPE.ABS, 54, y],
      [TYPE.ABS, 58, 1024], [TYPE.KEY, 330, 1], [TYPE.SYN, 0, 0],
    ]));
    writeFileSync(`${dir}/${i}u`, pack([
      [TYPE.ABS, 47, 0], [TYPE.ABS, 57, -1], [TYPE.KEY, 330, 0], [TYPE.SYN, 0, 0],
    ]));
    wait(down);
    lines.push("echo $EPOCHREALTIME", `cat /data/local/tmp/touch/${i}d > ${glass.path}`);
    wait(up);
    lines.push("echo $EPOCHREALTIME", `cat /data/local/tmp/touch/${i}u > ${glass.path}`);
  });
  writeFileSync("/tmp/touch/run.sh", `${lines.join("\n")}\n`);
  shell("mkdir -p /data/local/tmp/touch");
  adb("push", "/tmp/touch/.", "/data/local/tmp/touch/");
  return shell("sh /data/local/tmp/touch/run.sh").trim().split("\n").map((t) => Number(t) * 1000);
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
/** Types on the drawn keys, so the last word stays underlined. */
export const press = (letters, gap = 110) =>
  touch([...letters].map((letter, i) => ({ at: keys.get(letter), down: i * gap, up: i * gap + 45 })));
export { sleep };
