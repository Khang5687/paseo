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
    "Background: 3 subagents running; full report when done. Noted for the full report: tonight's last update (`559d5e1d31`) is out for the phone and iPad, and for your Mac once it's back online.",
    "",
    "❓ **Q901** - **Button color**: Which color does the button get on the login page?",
    "",
    "➡️ blue",
  ],
  // Works for half an hour, so what the plugin tells it waits in the queue above the message box.
  Busy: ["Busy."],
};
const agents = {};
const chats = {};
await client.patchDaemonConfig({ pluginsEnabled: true });
await client.installDirectoryPlugin(process.argv[3]);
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
