// Lab only. Chats that show each row whose text stands beside its buttons. Writes /tmp/world.json.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";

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
// A Word file a real app can open, and one no app claims.
const parts = mkdtempSync("/tmp/docx-");
mkdirSync(`${parts}/_rels`);
mkdirSync(`${parts}/word`);
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
writeFileSync(
  `${parts}/[Content_Types].xml`,
  `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
);
writeFileSync(
  `${parts}/_rels/.rels`,
  `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
);
writeFileSync(
  `${parts}/word/document.xml`,
  `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Every word of this letter came from the host.</w:t></w:r></w:p></w:body></w:document>`,
);
execFileSync("zip", ["-q", "-X", "-r", `${dir}/letter to Ken #1.docx`, "."], { cwd: parts });
writeFileSync(`${dir}/model.xyz`, randomBytes(5000));
const OPENS = ["letter to Ken #1.docx", "model.xyz"];
const git = (...rest) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
git("init", "-q", "-b", "main");
git("add", "README.md");
git("commit", "-qm", "init");
const reply = ["The files are ready.", ...[...OPENS, ...Object.keys(FILES)].map((name) => `[${name}](<${dir}/${name}>)`)];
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
