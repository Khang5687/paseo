// Lab only. Chats that show each row whose text stands beside its buttons. Writes /tmp/world.json.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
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
const dir = "/tmp/lab-projects/files";
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/README.md`, "# Files\n");
const FILES = { "one-kb.docx": 1024, "report.docx": 606_489, "big.zip": 60 * 1024 * 1024 };
for (const [name, size] of Object.entries(FILES)) writeFileSync(`${dir}/${name}`, randomBytes(size));
const git = (...rest) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
git("init", "-q", "-b", "main");
git("add", "README.md");
git("commit", "-qm", "init");
const reply = ["The files are ready.", ...Object.keys(FILES).map((name) => `[${name}](${dir}/${name})`)];
const made = await client.createWorkspace({
  source: { kind: "directory", path: dir },
  title: "Files",
  agent: {
    provider: "mock",
    model: "e2e-fast-stream",
    modeId: "load-test",
    cwd: dir,
    title: "Files",
    initialPrompt: "Start.",
    featureValues: { mockAssistantResponses: [reply.join("\n\n")] },
  },
});
if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
await client.waitForFinish(made.agent.id, 60_000);
const agents = { Files: made.agent.id };
const chats = { Files: made.workspace?.id ?? made.agent.workspaceId };
const offer = await client.getDaemonPairingOffer();
console.log("offer", offer.relayEnabled, Boolean(offer.url));
const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify({ serverId, chats, agents, dir, files: FILES, offer: offer.url }));
console.log(serverId, chats);
await client.close();
process.exit(0);
