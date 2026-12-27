// Lab: made-up chats for a test daemon (LAB_DAEMON=127.0.0.1:6767 on the GitHub Mac, where both apps look).
//   node lab/gpui/daemon.mjs <out.json>     seeds a running daemon and writes the ids
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "../..");
const require = createRequire(path.join(root, "packages/server/package.json"));
const { WebSocket } = require("ws");
const version = require(path.join(root, "packages/app/package.json")).version;

export async function connect() {
  const { DaemonClient } = await import(
    pathToFileURL(path.join(root, "packages/client/dist/daemon-client.js")).href
  );
  const client = new DaemonClient({
    url: `ws://${process.env.LAB_DAEMON}/ws`,
    clientId: `lab-${Math.random().toString(36).slice(2)}`,
    clientType: "browser",
    appVersion: version,
    webSocketFactory: (url, options) => new WebSocket(url, { headers: options?.headers }),
  });
  await client.connect();
  return client;
}

const WORDS =
  "the build keeps a copy of every file it reads so a later run can skip the work that did not change and only the part that differs is made again".split(
    " ",
  );
let seedValue = 7;
const random = () => {
  seedValue = (seedValue * 48271) % 2147483647;
  return seedValue / 2147483647;
};
const sentence = (n) =>
  `${Array.from({ length: n }, () => WORDS[Math.floor(random() * WORDS.length)]).join(" ")}.`;

/** One answer with what the owner's chats hold: headings, lists, a table, code, links, file paths. */
function answer(i) {
  return [
    `### Step ${i}: ${sentence(5)}`,
    "",
    `${sentence(40)} **${sentence(6)}** ${sentence(30)} See \`src/part-${i}.ts\` and [the notes](https://example.com/${i}).`,
    "",
    ...Array.from({ length: 5 }, () => `- ${sentence(14)}`),
    "",
    "| Part | Before | After |",
    "| --- | --- | --- |",
    ...Array.from(
      { length: 4 },
      (_, r) => `| ${sentence(3)} | ${r * 13 + i} ms | ${r * 7 + i} ms |`,
    ),
    "",
    "```ts",
    `export function part${i}(value: number): string {`,
    "  const scaled = value * 2;",
    '  return scaled > 10 ? `big ${scaled}` : "small";',
    "}",
    "```",
    "",
    sentence(60),
  ].join("\n");
}

// Everything a reply can hold that the fork draws its own way.
const FEATURES = [
  "The page is ready. Here is what each part draws.",
  "",
  "🏁 done **Sidebar**: 12 tests passed.",
  "",
  "❓ **Q12** - **Strip icons**: round or square? The strip shows one icon for each project.",
  "",
  "➡️ My pick: I use square icons with the project letter.",
  "",
  "---",
  "",
  "❓ **Q13** - **Night build**: start it at 3 or at 5?",
  "",
  "➡️ My pick: I start it at 3.",
  "",
  "C1: shows the free space, so we know the build fits",
  "",
  "```bash",
  "df -h /",
  "```",
  "",
  "```mermaid",
  "graph TD",
  "  A[Phone] --> B[Relay]",
  "  B --> C[Daemon]",
  "```",
  "",
  "| Part | Before | After |",
  "| --- | --- | --- |",
  "| Start | 900 ms | 400 ms |",
  "",
  "Inline math $a^2 + b^2 = c^2$, a file `docs/guide.md`, and a [link](https://example.com).",
  "",
  "```diff",
  "- const before = 1;",
  "+ const after = 2;",
  "```",
  "",
  "**Goal:** strip redesign, on track, 3 of 5 parts.",
  "",
  "**Left to do**",
  "- Me: **the export**, running",
  "- You: answer Q12, then I build the strip",
].join("\n");

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "ignore" });

function repo(name) {
  const dir = path.join(os.homedir(), "lab-projects", name);
  mkdirSync(path.join(dir, "src"), { recursive: true });
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  for (let i = 0; i < 30; i++) {
    writeFileSync(
      path.join(dir, "src", `part-${i}.ts`),
      Array.from(
        { length: 60 },
        (_, n) => `export const value${n} = ${n * i}; // ${sentence(6)}`,
      ).join("\n"),
    );
  }
  writeFileSync(
    path.join(dir, "docs/guide.md"),
    `# Guide\n\n- [ ] first\n- [x] second\n\n${answer(1)}\n`,
  );
  writeFileSync(path.join(dir, "docs/page.html"), "<h1>Hello</h1><p>A page.</p>\n");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "lab@example.com");
  git(dir, "config", "user.name", "Lab");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "start");
  return dir;
}

async function seed(out) {
  const client = await connect();
  const chat = async (dir, title, options) => {
    const { workspace, error } = await client.createWorkspace({
      source: { kind: "directory", path: dir },
      title,
    });
    if (!workspace) throw new Error(error);
    const agent = await client.createAgent({
      provider: "mock",
      cwd: dir,
      workspaceId: workspace.id,
      title,
      modeId: "load-test",
      ...options,
    });
    return { workspaceId: workspace.id, agentId: agent.id, title };
  };
  const say = async (agentId, text) => {
    await client.sendAgentMessage(agentId, text);
    await client.waitForFinish(agentId, 120_000);
  };
  const dirs = ["alpha", "beta", "gamma", "delta"].map(repo);
  const chats = {};
  // Two long chats to switch between: tool calls, thinking, diffs, then long answers.
  for (const key of ["longA", "longB"]) {
    const it = await chat(dirs[0], `Long chat ${key.at(-1)}`, {
      model: "ten-second-stream",
      featureValues: { mockAssistantResponses: Array.from({ length: 25 }, (_, i) => answer(i)) },
    });
    chats[key] = it;
    for (let i = 0; i < 25; i++) await say(it.agentId, `Do step ${i}: ${sentence(12)}`);
  }
  const tools = await Promise.all(
    ["toolsA", "toolsB"].map(async (key) => {
      const it = await chat(dirs[1], `Work chat ${key.at(-1)}`, { model: "ten-second-stream" });
      for (let i = 0; i < 6; i++) await say(it.agentId, `Fix the scroll, part ${i}`);
      return [key, it];
    }),
  );
  Object.assign(chats, Object.fromEntries(tools));
  chats.features = await chat(dirs[2], "Everything in one reply", {
    model: "ten-second-stream",
    featureValues: { mockAssistantResponses: [FEATURES] },
  });
  await say(chats.features.agentId, "Show me every part");
  // Writers: started and stopped by the measurement.
  for (const key of ["writerA", "writerB", "writerOpen"]) {
    // The one that is clicked sits high in the sidebar.
    chats[key] = await chat(dirs[key === "writerOpen" ? 0 : 3], `Writer ${key.slice(6)}`, {
      model: "thirty-minute-stream",
    });
  }
  // The rest of a sidebar.
  for (let i = 0; i < 12; i++) {
    const it = await chat(dirs[i % 4], `Side chat ${i + 1}`, {
      model: "ten-second-stream",
      featureValues: { mockAssistantResponses: [answer(i)] },
    });
    await say(it.agentId, "Hello");
  }
  const info = client.getLastServerInfoMessage();
  writeFileSync(out, JSON.stringify({ serverId: info?.serverId, chats }, null, 2));
  await client.close();
}

if (process.argv[1] === import.meta.filename) await seed(path.resolve(process.argv[2]));
