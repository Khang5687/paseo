// Fills a throwaway development daemon with what measure-app-speed.mjs needs: 200 chats in 15 projects, one chat with
// about 2,000 items, one project with a large diff, and six chats that can stream. Run it again to fill gaps.
//
//   PASEO_NODE_ENV=development PASEO_HOME=/tmp/speed-home PASEO_LISTEN=127.0.0.1:6812 PASEO_RELAY_ENABLED=false \
//     PASEO_WEB_UI_ENABLED=true npm run start &
//   node packages/app/scripts/seed-app-speed.mjs --url http://127.0.0.1:6812 --projects /tmp/speed-projects \
//     --world /tmp/world.json
//
// The chats use the daemon's own `mock` provider, so nothing calls a model. Never point it at a daemon with real chats.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    projects: { type: "string" },
    world: { type: "string" },
    client: {
      type: "string",
      default: new URL("../../client/dist/daemon-client.js", import.meta.url).pathname,
    },
  },
});
if (!args.url || !args.projects || !args.world)
  throw new Error("--url, --projects and --world are required");
if (new URL(args.url).port === "6767") throw new Error("6767 is the daemon with your real chats");

const PROJECTS = [
  "fitness",
  "reader",
  "homelab",
  "shop",
  "wedding",
  "forum",
  "agents",
  "translator",
  "vault",
  "care",
  "homework",
  "bridge",
  "paseo",
  "camera",
  "dictation",
];
const TITLES = [
  "Fix the login page",
  "Nightly backup",
  "Slow photo page",
  "Port the camera",
  "Invoice check",
  "Sleep chart colors",
  "Board icons",
  "Sync conflict on main",
  "Trình chọn bản dịch",
  "Search is wrong for long words",
  "Release notes",
  "Phone keyboard covers the box",
  "Move the disk",
];
const CHATS = 200;
const LONG_TITLE = "The very long chat";
const LONG_TURNS = 58;

const report = (
  n,
) => `**The build is ready on the phone and Mac.** The iPad version is still being made (${n}).

**Jobs since your last message**
- 🏁 done **board fixes**: all checks passed ([run](https://github.com/example/app/actions/runs/${n}))
- ⏳ running **iPad version**

| step | time | note |
|---|---:|---|
| check | 16m 39s | ok |
| desktop | 7m 14s | ok |

\`\`\`ts
export function pick<T extends { id: string }>(items: readonly T[], id: string): T | undefined {
  return items.find((item) => item.id === id);
}
\`\`\`
`;
const question = (n) => `
❓ **Q${n}** - **Which one**: Use the public list or our own?

➡️ Yes: the public list. "Yes" picks it.`;

function makeProject(name) {
  const dir = `${args.projects}/${name}`;
  if (existsSync(`${dir}/.git`)) return dir;
  mkdirSync(`${dir}/src`, { recursive: true });
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  const files = name === PROJECTS[0] ? 30 : 1;
  const lines = (file) =>
    Array.from(
      { length: 120 },
      (_, i) =>
        `export const value_${file}_${i} = compute(${i}, "old", { a: ${i * 3}, b: [1, 2, ${i}] });`,
    );
  const write = (change) => {
    for (let file = 0; file < files; file += 1)
      writeFileSync(`${dir}/src/mod${file}.ts`, `${lines(file).map(change).join("\n")}\n`);
  };
  writeFileSync(`${dir}/README.md`, `# ${name}\n\nA test project.\n`);
  write((line) => line);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  // Without a remote the host has no count of changed lines, and a real project has one.
  git("init", "-q", "--bare", `${dir}/.git/lab-origin`);
  git("remote", "add", "origin", `${dir}/.git/lab-origin`);
  git("push", "-q", "-u", "origin", "main");
  write((line, i) => (i % 5 < 2 ? line.replace("old", "new") : line));
  return dir;
}

const { DaemonClient } = await import(args.client);
async function connect() {
  const client = new DaemonClient({
    url: `${args.url.replace(/^http/, "ws")}/ws`,
    clientId: `seed-${randomUUID()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  await client.connect();
  return client;
}
async function connectWhenUp() {
  for (let left = 60; ; left -= 1) {
    try {
      return await connect();
    } catch (error) {
      if (left === 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

const client = await connectWhenUp();
const have = new Map();
for (let cursor; ; ) {
  const page = await client.fetchAgents({ page: { limit: 200, ...(cursor ? { cursor } : {}) } });
  for (const { agent } of page.entries)
    have.set(agent.title, { agentId: agent.id, workspaceId: agent.workspaceId });
  cursor = page.pageInfo?.nextCursor;
  if (!cursor) break;
}

async function chat({ dir, title, prompt = "Start.", model = "e2e-fast-stream", replies }) {
  if (have.has(title)) return have.get(title);
  const made = await client.createWorkspace({
    source: { kind: "directory", path: dir },
    title,
    agent: {
      provider: "mock",
      model,
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: prompt,
      ...(replies ? { featureValues: { mockAssistantResponses: replies } } : {}),
    },
  });
  if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
  return { agentId: made.agent.id, workspaceId: made.workspace?.id ?? made.agent.workspaceId };
}

const dirs = PROJECTS.map(makeProject);
const made = [];
for (let first = 0; first < CHATS; first += 4) {
  made.push(
    ...(await Promise.all(
      [0, 1, 2, 3].map(async (offset) => {
        const n = first + offset;
        const project = n % PROJECTS.length;
        const title = `${TITLES[n % TITLES.length]} ${n}`;
        // Lab only: a last reply of several screens, so the list has to scroll to its end.
        const text = report(n).repeat(process.env.LABEL?.includes("tall") ? 5 : 1);
        const replies = [n % 20 === 7 ? text + question(n) : text];
        const { agentId, workspaceId } = await chat({ dir: dirs[project], title, replies });
        return { n, project: PROJECTS[project], title, agentId, workspaceId };
      }),
    )),
  );
}

const longTurn = "emit 34 tool agent stream updates";
const hadLong = have.has(LONG_TITLE);
const big = await chat({ dir: dirs[0], title: LONG_TITLE, prompt: `${longTurn} (start)` });
if (!hadLong) {
  for (let turn = 0; turn < LONG_TURNS; turn += 1) {
    await client.waitForFinish(big.agentId, 60_000);
    await client.sendAgentMessage(big.agentId, `${longTurn} (${turn})`);
  }
}
await client.waitForFinish(big.agentId, 60_000);

const streaming = [];
const streams = [];
for (let n = 0; n < 6; n += 1) {
  const { agentId, workspaceId } = await chat({
    dir: dirs[n + 1],
    title: `Streams ${n}`,
    model: "thirty-minute-stream",
    prompt: "emit 3 tool agent stream updates",
  });
  await client.waitForFinish(agentId, 60_000);
  streaming.push(agentId);
  streams.push({ agentId, workspaceId });
}

const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync(args.world, JSON.stringify({ serverId, made, big, streaming, streams }, null, 1));
console.log(`${made.length} chats, one long chat and ${streaming.length} streams on ${serverId}`);
await client.close();
process.exit(0);
