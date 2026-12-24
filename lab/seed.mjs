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
const fence = (code) => ["```bash", code, "```", ""];
const REPLIES = {
  // The owner's own card, 2026-12-24.
  "School manager": [
    "Both tests are still running.",
    "",
    "C21: deletes the spare copy of your school sign-in that the recorder left on the Omen",
    ...fence("echo deleted"),
    "Left to do:",
    "- **You:** send the code-link email to Dr. Dwight from Outlook Drafts, and run C21 (earlier message) to delete the spare copy of your school sign-in.",
    "- **Me:** the two tests.",
  ],
  theLink: [
    "The site is built. The rest needs your account.",
    "",
    "C4: make the Cloudflare token the site needs and save it for the agents",
    ...fence("echo token-saved"),
    "C5: let agents publish theLink's site from this machine",
    ...fence("sudo systemctl restart agent-broker"),
    "Left to do:",
    "- **You:** make the token, then run C4, C5",
  ],
  "Login page": [
    "Before I go on.",
    "",
    "❓ **Q901** - **Button color**: Which color does the button get on the login page?",
    "",
    "➡️ blue",
  ],
};
const BUSY = "Long build";
REPLIES[BUSY] = [];
const chats = {};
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
      model: title === BUSY ? "thirty-minute-stream" : "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
      ...(title === BUSY ? {} : { featureValues: { mockAssistantResponses: [lines.join("\n")] } }),
    },
  });
  if (made.error || !made.agent) throw new Error(JSON.stringify(made).slice(0, 500));
  if (title !== BUSY) await client.waitForFinish(made.agent.id, 60_000);
  chats[title] = made.workspace?.id ?? made.agent.workspaceId;
}
const serverId = client.getLastServerInfoMessage()?.serverId;
if (!serverId) throw new Error("the daemon did not say its server id");
writeFileSync("/tmp/world.json", JSON.stringify({ serverId, chats }));
console.log(serverId, chats);
await client.close();
process.exit(0);
