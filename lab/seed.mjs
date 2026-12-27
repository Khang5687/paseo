// Lab only. Per variant a chat whose agent answers fast, and one whose agent works ten seconds. Writes /tmp/world.json.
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
const chats = {};
const agents = {};
const names = process.argv.slice(3);
for (const title of names.flatMap((name) => [`${name} quiet`, `${name} busy`])) {
  const dir = `/tmp/lab-projects/${title.toLowerCase().replaceAll(" ", "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/README.md`, "# Paseo\n");
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  git("init", "-q", "-b", "main");
  git("add", "README.md");
  git("commit", "-qm", "init");
  const made = await client.createWorkspace({
    source: { kind: "directory", path: dir },
    title,
    agent: {
      provider: "mock",
      model: title.endsWith("busy") ? "ten-second-stream" : "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
    },
  });
  if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
  await client.waitForFinish(made.agent.id, 60_000);
  agents[title] = made.agent.id;
  chats[title] = made.workspace?.id ?? made.agent.workspaceId;
}
const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify({ serverId, chats, agents }));
console.log(serverId, chats);
await client.close();
process.exit(0);
