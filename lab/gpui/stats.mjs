// Lab: turns results.json files into middle values with lowest and highest, one line per number.
//   node lab/gpui/stats.mjs <results.json> [more results.json]
import { readFileSync } from "node:fs";

const rows = process.argv.slice(2).flatMap((file) => JSON.parse(readFileSync(file, "utf8")));
const QUIET = 0.02;

/** Frames after the action. */
const after = (run) => (run.frames ?? []).filter((frame) => frame[0] > 0);
/** When the picture was (nearly) the one it ended with, and stayed so. */
function settled(run) {
  const frames = after(run);
  let at = null;
  for (const [ms, , left] of frames) {
    if (left > QUIET) at = null;
    else at ??= ms;
  }
  return at;
}
const firstChange = (run) => after(run).find((frame) => frame[1] > QUIET)?.[0] ?? null;

/** While the wheel turns (360 events, 3 s): new pictures a second, and the longest wait for one. */
function scrolling(run) {
  const frames = after(run).filter((frame) => frame[1] > 0.001);
  // The list may reach its end before the wheel stops; only the moving part counts.
  const moving = frames.filter((frame) => frame[0] <= 3000);
  if (moving.length < 10) return null;
  const waits = moving.slice(1).map((frame, i) => frame[0] - moving[i][0]);
  const seconds = (moving.at(-1)[0] - moving[0][0]) / 1000;
  const sorted = waits.toSorted((a, b) => a - b);
  return {
    perSecond: (moving.length - 1) / seconds,
    worst: sorted.at(-1),
    late: waits.filter((ms) => ms > 34).length / seconds,
  };
}

const numbers = {
  "start: first picture (ms)": (r) => [r.start && firstChange(r.start)],
  "start: ready (ms)": (r) => [r.start && settled(r.start)],
  "idle: processor s/min": (r) => [r.idle?.appSecPerMin],
  "idle: macOS screen s/min": (r) => [r.idle?.windowServerSecPerMin],
  "2 write unseen: processor s/min": (r) => [r.twoWriting?.appSecPerMin],
  "2 write unseen: macOS screen s/min": (r) => [r.twoWriting?.windowServerSecPerMin],
  "1 writes on screen: processor s/min": (r) => [r.openWriting?.appSecPerMin],
  "1 writes on screen: macOS screen s/min": (r) => [r.openWriting?.windowServerSecPerMin],
  "1 writes on screen: pictures/s": (r) => {
    const frames = r.writingFrames?.frames;
    return [frames?.length > 1 ? (frames.length / (frames.at(-1)[0] - frames[0][0])) * 1000 : null];
  },
  "memory after start (MB)": (r) => [r.memoryStart?.footprintMB],
  "memory at the end (MB)": (r) => [r.memoryEnd?.footprintMB],
  processes: (r) => [r.memoryEnd?.processes],
  "open a chat, first time: first change (ms)": (r) => r.open.slice(0, 4).map(firstChange),
  "open a chat, first time: ready (ms)": (r) => r.open.slice(0, 4).map(settled),
  "open a chat, again: first change (ms)": (r) => r.open.slice(4).map(firstChange),
  "open a chat, again: ready (ms)": (r) => r.open.slice(4).map(settled),
  "scroll: pictures/s": (r) => r.scroll.map((s) => scrolling(s)?.perSecond),
  "scroll: longest wait (ms)": (r) => r.scroll.map((s) => scrolling(s)?.worst),
  "scroll: late pictures/s": (r) => r.scroll.map((s) => scrolling(s)?.late),
  "scroll: processor s per 3 s of wheel": (r) => r.scroll.map((s) => s.cpuSeconds),
};

const show = (n) => (n >= 100 ? Math.round(n) : Number(n.toFixed(1)));
console.log(`| | Electron | GPUI |\n| --- | --- | --- |`);
for (const [name, read] of Object.entries(numbers)) {
  const cells = ["electron", "gpui"].map((app) => {
    const values = rows
      .filter((row) => row.app === app)
      .flatMap(read)
      .filter((value) => typeof value === "number" && Number.isFinite(value))
      .toSorted((a, b) => a - b);
    if (values.length === 0) return "-";
    const half = (values.length - 1) / 2;
    const middle = (values[Math.floor(half)] + values[Math.ceil(half)]) / 2;
    return `${show(middle)} (${show(values[0])} to ${show(values.at(-1))}, n=${values.length})`;
  });
  console.log(`| ${name} | ${cells.join(" | ")} |`);
}
for (const row of rows) if (row.error) console.log(`round ${row.round} ${row.app}: ${row.error}`);
