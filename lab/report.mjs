// report.mjs <samples.json>: one table, the middle of all tries and every try behind it.
import { readFileSync } from "node:fs";

const samples = JSON.parse(readFileSync(process.argv[2], "utf8"));
const PARTS = [
  ["common", "said", 'word in 2000 messages: the bar says "1 of …"'],
  ["common", "first", "word in 2000 messages: first match marked"],
  ["common", "marked", "word in 2000 messages: first match marked, even off the screen"],
  ["common", "count", "word in 2000 messages: full count"],
  ["common, keyboard away", "seen", "the same match, after the keyboard is put away"],
  ["next", "shown", "next match (Enter)"],
  ["previous", "shown", "back one match"],
  ["wrap", "shown", "jump to the other end of the chat"],
  ["old", "said", 'word in one old message, not loaded: the bar says "1 of 1"'],
  ["old", "first", "word in one old message, not loaded: marked"],
  ["old", "marked", "word in one old message, not loaded: marked, even off the screen"],
  ["old at once", "first", "the same word put in whole, not letter by letter: marked"],
  ["near", "said", "word one turn up, loaded: the bar says 1 of 1"],
  ["near", "first", "word one turn up, loaded: marked"],
  ["near at once", "first", "the same word put in whole: marked"],
  ["middle", "said", "word in the middle of the chat, not loaded: the bar says 1 of 1"],
  ["middle", "first", "word in the middle of the chat, not loaded: marked"],
  ["middle at once", "first", "the same word put in whole: marked"],
  ["wrap after 0.5 s", "shown", "jump to the other end 0.5 s after the first match"],
  ["open", "text", "the app starts in the chat: its text shows"],
  ["switch", "text", "from another chat to this one: its text shows"],
  ["old, keyboard away", "seen", "the same match, after the keyboard is put away"],
  ["last", "first", "word in the last messages: first match marked"],
  ["last", "count", "word in the last messages: full count"],
  ["none", "count", 'word nowhere: "No matches"'],
  ["common", "all", "host alone, word in 2000 messages: all pages"],
  ["common", "firstPage", "host alone, word in 2000 messages: first page"],
  ["old", "all", "host alone, word in one old message"],
  ["none", "all", "host alone, word nowhere"],
];
for (const sample of samples) if (sample.app === "host") sample.firstPage = sample.first;
const median = (list) => {
  const sorted = list.toSorted((a, b) => a - b);
  if (sorted.length === 0) return null;
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const show = (ms) => {
  if (ms === null) return "never";
  if (ms === undefined) return "-";
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms)} ms`;
};
const places = [...new Set(samples.map(({ app, width, host }) => JSON.stringify({ app, width, host })))];
for (const key of places) {
  const place = JSON.parse(key);
  const here = samples.filter(
    ({ app, width, host }) => app === place.app && width === place.width && host === place.host,
  );
  const variants = [...new Set(here.map(({ variant }) => variant))];
  console.log(`\n### ${[place.app, place.width, `host ${place.host}`].filter(Boolean).join(", ")}\n`);
  console.log(`| what | ${variants.join(" | ")} | every try, ms |`);
  console.log(`|---|${variants.map(() => "---:|").join("")}---|`);
  for (const [part, field, name] of PARTS) {
    if ((place.app === "host") !== name.startsWith("host")) continue;
    const tries = variants.map((variant) =>
      here
        .filter((sample) => sample.variant === variant && sample.part === part && field in sample)
        .map((sample) => sample[field]),
    );
    if (tries.every((list) => list.length === 0)) continue;
    if (field === "marked" && place.app !== "android") continue;
    // "Never" is the slowest a try can be.
    const middle = tries.map((list) => {
      if (list.length === 0) return undefined;
      const ms = median(list.map((one) => one ?? Infinity));
      return ms === Infinity ? null : ms;
    });
    const raw = tries.map((list, i) => {
      const words = list.map((ms) => (ms === null ? "never" : Math.round(ms))).join(" ");
      return `${variants[i]}: ${words}`;
    });
    console.log(`| ${name} | ${middle.map(show).join(" | ")} | ${raw.join("; ")} |`);
  }
}
const said = new Set(
  samples
    .filter(({ status, part }) => status !== undefined && !["next", "previous"].includes(part))
    .map(({ app, variant, part, status }) => `${app} ${variant} ${part}: "${status}"`),
);
console.log(`\nWhat the find bar said at the end:\n\n${[...said].map((line) => `- ${line}`).join("\n")}`);
