// Lab only. One chat per text size, each with a command that waits on him. Writes /tmp/world.json.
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
// The script of the owner's film: about thirty lines in bursts, then a prompt that waits.
writeFileSync(
  "/tmp/clean-up.sh",
  `echo "1. Test branches on this machine"
for i in $(seq 1 12); do echo "test/commit-time-$i: already gone"; sleep 0.15; done
echo "2. Test branches on GitHub"
for i in $(seq 1 5); do echo "error: failed to push some refs to"; echo "'https://github.com/example/app-$i.git'"; sleep 0.3; done
echo "3. Nine private test repos on GitHub"
echo
echo "! First copy your one-time code: AB12-CD34"
echo -n "Press Enter to open https://github.com/login/device in your browser... "
while read -r answer; do
  for i in $(seq 1 6); do echo "more $i $answer"; sleep 0.4; done
done
`,
);
const reply = `Background: 6 subagents running; full report when done.

C51: Cleans up after our tests: old test branches and nine private test projects on your GitHub (replaces C50; GitHub asks you twice in the browser)
\`\`\`bash
bash /tmp/clean-up.sh
\`\`\`

Goal: **Phone feels good**, waits on you, 3 of 5 done.

Left to do:
- You: run C51, then I check **the disk**
`;
const chats = {};
const agents = {};
const names = process.argv.slice(3);
for (const title of names.flatMap((name) => [`Manager ${name} 15`, `Manager ${name} 18`])) {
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
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
      featureValues: { mockAssistantResponses: [reply] },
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
