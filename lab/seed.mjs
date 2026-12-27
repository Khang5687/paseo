// Lab only. The owner's case: a question to answer, and a chat that works. Writes /tmp/world.json.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { connect } from "./host.mjs";

const client = await connect(process.argv[2]);
const LONG = Array.from({ length: 14 }, (_, i) => `${i + 1}. The post says what changed in build ${i + 1}.`).join("\n");
const REPLY = [
  LONG,
  "",
  "The change is ready to go out on XDA. One thing before I go on.",
  "",
  "❓ **Q12** - **Second post**: do I also change the first post?",
  "",
  "➡️ My pick: I change both posts so they say the same.",
].join("\n");
const agents = {};
const chats = {};
for (const title of ["Slow", "List", "Notes"]) {
  const dir = `/tmp/lab-projects/${title.toLowerCase()}`;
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
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Post the change on XDA.",
      featureValues: { mockAssistantResponses: [REPLY] },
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
