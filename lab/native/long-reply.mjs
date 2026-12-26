// The test daemon's own provider also takes "one reply of 400 lines": that many at once, then more of the same reply
// word by word. Its built file is changed, because the daemon of a run is the one of its last version.
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2] ?? "packages/server/dist/server/server/agent/providers/mock-load-test-agent.js";
let source = readFileSync(file, "utf8");
const change = (old, next) => {
  if (source.split(old).length !== 2) throw new Error(`the provider has changed: ${old}`);
  source = source.replace(old, next);
};

function labReplyQueue(turn) {
  const asked = /one reply of (\d+) (code lines|list items|table rows|lines)/.exec(promptToText(turn.prompt));
  if (!asked) return null;
  const first = Number(asked[1]);
  const fence = "\u0060".repeat(3);
  const line = (n) => {
    if (asked[2] === "list items") return `- Step ${n}: look at the list again\n`;
    if (asked[2] === "table rows")
      return `${n === 0 ? "| Step | File | Result |\n|---|---|---|\n" : ""}| ${n} | list ${n} | looks right |\n`;
    if (asked[2] === "code lines") return `${n === 0 ? `${fence}ts\n` : ""}const step${n} = check(list, ${n});\n`;
    if (n % 10 === 0) return `\n## Part ${n / 10 + 1}\n\n`;
    if (n % 10 === 1) return "The list keeps its place while more words come in below.\n\n";
    return `- Step ${n}: look at the list again\n`;
  };
  const text = (from, to) => Array.from({ length: to - from }, (_, at) => line(from + at)).join("");
  if (turn.cycle === 1) return [{ kind: "assistant_token", text: text(0, first) }];
  const from = first + (turn.cycle - 2) * 50;
  return tokenize(text(from, from + 50)).map((word) => ({ kind: "assistant_token", text: word }));
}

change("turn.queue = turn.burst", "turn.queue = labReplyQueue(turn) ?? (turn.burst");
change(": buildCycleQueue(turn.turnId, turn.cycle);", ": buildCycleQueue(turn.turnId, turn.cycle));");
writeFileSync(file, `${source}\n${labReplyQueue}\n`);
