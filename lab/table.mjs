// table.mjs <dir> <variant...>: medians over all rounds, the first variant is the base.
import { readFileSync, readdirSync } from "node:fs";
const [dir, ...names] = process.argv.slice(2);
const median = (list) => {
  const sorted = list.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : NaN;
};
const load = (match) => {
  const parts = {};
  for (const file of readdirSync(dir).filter((name) => match.test(name))) {
    const { rows } = JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
    for (const [part, samples] of Object.entries(rows)) (parts[part] ??= []).push(...samples);
  }
  return parts;
};
const short = (value) => (Number.isFinite(value) ? (value >= 100 ? Math.round(value) : Math.round(value * 10) / 10) : "-");
const all = Object.fromEntries(
  names.map((name) => [name, { times: load(new RegExp(`^${name}-\\d+\\.json$`)), renders: load(new RegExp(`^renders-${name}\\.json$`)) }]),
);
console.log("| part | build | n | seen ms (min to max) | work ms | script | layout | sent | received | KB | renders | mounts | missed |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const part of Object.keys(all[names[0]].times)) {
  for (const name of names) {
    const samples = all[name].times[part] ?? [];
    const of = (key) => median(samples.map((sample) => sample[key]));
    const seen = samples.map((sample) => sample.seen);
    const react = (all[name].renders[part] ?? []).map((sample) => sample.react ?? {});
    console.log(
      `| ${part} | ${name} | ${samples.length} | ${short(of("seen"))} (${short(Math.min(...seen))} to ${short(Math.max(...seen))}) | ${short(of("work"))} | ${short(of("script"))} | ${short(of("layout"))} | ${of("sent")} | ${of("received")} | ${short(of("bytes") / 1024)} | ${median(react.map((r) => r.renders))} | ${median(react.map((r) => r.mounts))} | ${short(of("missedShare") * 100)} |`,
    );
  }
}
