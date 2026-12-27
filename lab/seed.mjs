// Lab only. Chats that show each row whose text stands beside its buttons. Writes /tmp/world.json.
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
const REPLIES = {
  Manager: [
    "The price list is done. I checked it against the shop, and the two old lines are gone.",
    "",
    "Next I send it to you, once you say yes on the card below.",
  ],
  Questions: [
    "Two things for you.",
    "",
    "C1: shows the folder",
    "",
    "```bash",
    "ls -la",
    "```",
    "",
    "❓ **Q901** - **Button color**: Which color does the button get on the login page?",
    "",
    "➡️ My pick: I make it blue.",
  ],
};
const agents = {};
const chats = {};
await client.patchDaemonConfig({ pluginsEnabled: true });
for (const plugin of process.argv.slice(3)) await client.installDirectoryPlugin(plugin);
REPLIES["Manager new"] = REPLIES.Manager;
REPLIES.Posts = ["I wrote the answer for the thread. It waits on the card below."];
REPLIES["Posts new"] = REPLIES.Posts;
for (const [title, lines] of Object.entries(REPLIES)) {
  const dir = `/tmp/lab-projects/${title.toLowerCase().replace(" ", "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/README.md`, `# ${title}\n`);
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  const made = await client.createWorkspace({
    source: { kind: "directory", path: dir },
    title,
    agent: {
      provider: "mock",
      model: title === "Busy" ? "thirty-minute-stream" : "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
      ...(title === "Busy" ? {} : { featureValues: { mockAssistantResponses: [lines.join("\n"), "Noted.", "Noted.", "Noted."] } }),
    },
  });
  if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
  if (title !== "Busy") await client.waitForFinish(made.agent.id, 60_000);
  agents[title] = made.agent.id;
  chats[title] = made.workspace?.id ?? made.agent.workspaceId;
}
const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify({ serverId, chats, agents }));
console.log(serverId, chats);
await client.close();
process.exit(0);
