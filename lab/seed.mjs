// Lab only. A long chat and one with many pills. Writes /tmp/world.json.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const { DaemonClient } = await import(process.argv[2]);
async function connect(left = 60) {
  const client = new DaemonClient({
    url: "ws://127.0.0.1:6812/ws",
    clientId: `seed-${randomUUID()}`,
    clientType: "cli",
    appVersion: "0.99.0",
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    return client;
  } catch (error) {
    if (left === 0) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return connect(left - 1);
  }
}
const client = await connect();

const LOREM = "The words of a long reply run up under the name of the chat, and there they have to fade away without a dark patch on the picture. ";
const LONG = Array.from({ length: 9 }, (_, i) => `### Part ${i + 1}\n\n${LOREM.repeat(2)}\n\n- one thing\n- another thing\n\n\`\`\`ts\nconst part = ${i + 1};\n\`\`\``).join("\n\n");
const ASKS = [
  ...[1, 2, 3].map((n) => `❓ **Q${n}** - **Question ${n}**: which way do we go here?\n\n➡️ My pick: I take the first way.\n\n---`),
  "C1: shows the state of the build",
  "```bash\necho state\n```",
  "C2: cleans the old files",
  "```bash\necho clean\n```",
].join("\n\n");
const world = { chats: {}, agents: {} };
for (const [title, replies] of [
  ["A long chat about pictures", [LONG, LONG]],
  ["Many pills", [LONG, ASKS]],
]) {
  const dir = `/tmp/lab-projects/${title.toLowerCase().replaceAll(" ", "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/README.md`, `# ${title}\n`);
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(`${dir}/README.md`, `# ${title}\n${"changed line\n".repeat(1234)}`);
  const made = await client.createWorkspace({
    source: { kind: "directory", path: dir },
    title,
    agent: {
      provider: "mock",
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
      featureValues: { mockAssistantResponses: replies },
    },
  });
  if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
  await client.waitForFinish(made.agent.id, 60_000);
  await client.sendAgentMessage(made.agent.id, "Go on.");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await client.waitForFinish(made.agent.id, 60_000);
  world.chats[title] = made.workspace?.id ?? made.agent.workspaceId;
  world.agents[title] = made.agent.id;
}
world.serverId = client.getLastServerInfoMessage()?.serverId;
if (!world.serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify(world));
console.log(world);
await client.close();
process.exit(0);
