// Lab only. Chats that show each row whose text stands beside its buttons. Writes /tmp/world.json.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";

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
execFileSync("zip", ["-q", "-X", "-r", `${dir}/Thư gửi Ken (1).docx`, "."], { cwd: parts });
mkdirSync(`${dir}/other`, { recursive: true });
writeFileSync(`${dir}/other/report.docx`, randomBytes(400_000));
writeFileSync(`${dir}/model.xyz`, randomBytes(5000));
/** A plain PDF: big words to see the page, small ones to see how sharp a zoom is. */
function pdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = [];
  for (let page = 1; page <= pages; page += 1) {
    const small = Array.from({ length: 60 }, (_, row) =>
      `1 0 0 1 60 ${640 - row * 9.5} Tm (Row ${row + 1} of page ${page}: the quick brown fox jumps over the lazy dog, 0123456789.) Tj`);
    const text = `BT /F1 40 Tf 1 0 0 1 60 740 Tm (Page ${page} of ${pages}) Tj /F1 7 Tf ${small.join(" ")} ET`;
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${objects.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`);
    kids.push(`${objects.length} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.join(" ")}] >>`;
  let out = "%PDF-1.4\n";
  const at = objects.map((body, index) => {
    const start = out.length;
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += at.map((start) => `${String(start).padStart(10, "0")} 00000 n \n`).join("");
  return `${out}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}
writeFileSync(`${dir}/one-page.pdf`, pdf(1));
writeFileSync(`${dir}/hundred-pages.pdf`, pdf(100));
writeFileSync(`${dir}/broken.pdf`, randomBytes(3000));
execFileSync("qpdf", ["--encrypt", "geheim", "eigenaar", "256", "--", `${dir}/one-page.pdf`, `${dir}/password.pdf`]);
/** Seven pages: the fourth is no page at all, the sixth is a page whose drawing is junk. */
function badPages() {
  let bytes = Buffer.from(pdf(7), "latin1");
  const swap = (from, to, by) => {
    const start = bytes.indexOf(from) + from.length;
    const end = bytes.indexOf(to, start);
    by(bytes.subarray(start, end));
  };
  swap("\n11 0 obj\n", "\nendobj", (body) => body.fill(" ") && body.write("null"));
  swap("\n14 0 obj\n", "\nendobj", (body) => randomBytes(body.indexOf("\nendstream") - body.indexOf("stream\n") - 7).copy(body, body.indexOf("stream\n") + 7));
  return bytes;
}
writeFileSync(`${dir}/bad-pages.pdf`, badPages());
writeFileSync(`${dir}/long.ts`, Array.from({ length: 400 }, (_, n) => `export const line${n + 1} = ${n + 1};${n % 3 ? "" : " // a long remark that does not fit beside the code on a phone, so it goes on below it"}`).join("\n"));
for (const name of ["agent-lifecycle.md", "keyboard-shortcuts.md"]) writeFileSync(`${dir}/${name}`, readFileSync(`docs/${name}`));
const OPENS = ["one-page.pdf", "hundred-pages.pdf", "broken.pdf", "password.pdf", "bad-pages.pdf", "Thư gửi Ken (1).docx", "model.xyz"];
const git = (...rest) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
git("init", "-q", "-b", "main");
git("add", "README.md");
git("commit", "-qm", "init");
const reply = ["The files are ready.", "`long.ts:300`", "`long.ts:20`", "`agent-lifecycle.md:751`", "`agent-lifecycle.md:400`", "`keyboard-shortcuts.md:139`", ...(process.env.LAB?.startsWith("vl") ? [] : [...OPENS, ...Object.keys(FILES)]).map((name) => `[${name}](<${dir}/${name}>)`), `[the other one](<${dir}/other/report.docx>)`];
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
