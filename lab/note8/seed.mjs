// The big made-up chat: `makeChat` in a running host, then `fillChat` straight into its stopped database.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { OLD_WORDS, WORDS } from "./words.mjs";

const TURNS = 800;
const REPLIES = 5; // per turn, so 4800 messages
const TEXT_BYTES = 3_200_000;
const LONGEST = 27_000;
const TOOLS = 6000;
const TOOL_BYTES = 60_000_000;

/** Always the same numbers, so every run has the same chat. */
let state = 20261225;
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
const pick = (list) => list[Math.floor(random() * list.length)];
let made = 0;
const id = (kind) => `${kind}-${String((made += 1)).padStart(6, "0")}`;

const ENGLISH =
  "the build passed on both machines and queue drained before next check so we can move small lamp to other shelf while river gauge keeps its slow count paper boats need fresh paint table near window holds seven cups a cat sleeps under stairs every morning engine room stays warm old map shows three roads one bridge no gate".split(
    " ",
  );
const VIETNAMESE =
  "được đường nhà cửa sổ sáng nay trời mưa nhẹ con mèo ngủ dưới cầu thang chúng ta sẽ kiểm tra lại máy chủ rồi gửi kết quả cho mọi người bản đồ cũ có ba con đường một cây cầu không cổng".split(
    " ",
  );
const sentence = (words, size) => {
  const text = Array.from({ length: size }, () => pick(words)).join(" ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
};
const say = () => sentence(random() < 0.3 ? VIETNAMESE : ENGLISH, 8 + Math.floor(random() * 14));
const paragraph = () => Array.from({ length: 1 + Math.floor(random() * 3) }, say).join(" ");
const several = (length, make) => Array.from({ length }, (_, i) => make(i)).join("\n");
const BLOCKS = [
  paragraph,
  paragraph,
  () => several(4, () => `- **${pick(ENGLISH)}** ${say()}`),
  () => several(3, (i) => `${i + 1}. ${say()}`),
  () =>
    `See [${pick(ENGLISH)} ${pick(ENGLISH)}](https://example.com/${pick(ENGLISH)}) and \`${pick(ENGLISH)}_id\`.`,
  () =>
    `| step | time | note |\n|---|---:|---|\n${several(4, () => `| ${pick(ENGLISH)} | ${Math.floor(random() * 900)} ms | ${pick(VIETNAMESE)} ok |`)}`,
  () =>
    `\`\`\`ts\n${several(5, () => `const ${pick(ENGLISH)} = compute(${Math.floor(random() * 999)}, "${pick(ENGLISH)}");`)}\n\`\`\``,
];
function reply(size) {
  let text = paragraph();
  while (text.length < size) {
    if (random() < 0.12) text += `\n\n### ${pick(ENGLISH)} ${pick(ENGLISH)}`;
    text += `\n\n${pick(BLOCKS)()}`;
  }
  return text;
}
/** The first paragraph is always plain text, so the word can be marked. */
const put = (text, word) => text.replace(" ", ` ${word} `);

/** In the first plain paragraph after four fifths of the text. */
function putDeep(text, word) {
  const from = Math.floor(text.length * 0.8);
  const deep = text.slice(from).replace(/\n\n(\p{Lu}\p{L}*) /u, `\n\n$1 ${word} `);
  if (!deep.includes(word)) throw new Error("no paragraph far down");
  return text.slice(0, from) + deep;
}

export function makeEntries() {
  const entries = [];
  const step = (19 * 86_400_000) / (TURNS * 15);
  let clock = Date.now() - 20 * 86_400_000;
  const stats = { messages: 0, bytes: 0, longest: 0, tools: 0, toolBytes: 0, common: 0 };
  // Lines to cut each tool's output from, at a new place each time.
  const lines = several(3000, (i) => `${i}: ${say()}`);
  const add = (turnId, item) => {
    clock += step;
    entries.push({ provider: "mock", turnId, timestamp: new Date(clock).toISOString(), item });
  };
  const message = (turnId, type, text) => {
    const bytes = Buffer.byteLength(text);
    stats.messages += 1;
    stats.bytes += bytes;
    stats.longest = Math.max(stats.longest, bytes);
    if (text.includes(WORDS.common)) stats.common += 1;
    add(turnId, { type, text, messageId: id("message") });
  };
  const tool = (turnId) => {
    stats.tools += 1;
    const size = Math.floor((TOOL_BYTES / TOOLS) * (0.2 + random() * 1.4));
    const from = Math.floor(random() * 60_000);
    const output = lines.slice(from, from + size);
    stats.toolBytes += Buffer.byteLength(output);
    const [name, detail] =
      stats.tools % 3 === 0
        ? ["Read", { type: "read", filePath: `/src/${pick(ENGLISH)}.ts`, content: output }]
        : ["Bash", { type: "shell", command: `cat ${pick(ENGLISH)}.log`, output, exitCode: 0 }];
    add(turnId, { type: "tool_call", callId: id("call"), status: "completed", error: null, name, detail });
  };
  const average = TEXT_BYTES / (TURNS * (REPLIES + 1));
  for (let turn = 0; turn < TURNS; turn += 1) {
    const turnId = id("turn");
    const isLast = turn === TURNS - 1;
    let ask = random() < 0.5 ? say() : `${say()}\n${say()}`;
    if (turn % 2 === 0) ask = put(ask, WORDS.common);
    if (isLast) ask = put(ask, WORDS.last);
    if (turn === TURNS - 2) ask = put(ask, WORDS.near);
    const olds = OLD_WORDS.filter(({ at }) => Math.floor(at * TURNS) === turn);
    for (const { word, reply: where } of olds) if (where === "ask") ask = put(ask, word);
    message(turnId, "user_message", ask);
    add(turnId, { type: "reasoning", text: paragraph() });
    for (let i = 0; i < REPLIES; i += 1) {
      const isEnd = i === REPLIES - 1;
      const isLongest = turn === TURNS / 2 && isEnd;
      let text = reply(isLongest ? LONGEST * 0.93 : average * random() ** 2 * 2.7);
      if ((turn * REPLIES + i) % 5 < 2) text = put(text, WORDS.common);
      if (isLongest) text = putDeep(text, WORDS.deep);
      if (turn === 9 && isEnd) text = put(text, WORDS.old);
      for (const { word, reply: where } of olds)
        if ((where === "last" && isEnd) || (where === "middle" && i === 1)) text = put(text, word);
      if (isLast && isEnd) text = put(put(text, WORDS.last), WORDS.common);
      if (turn === TURNS - 2 && isEnd)
        text += `\n\nHere is ${WORDS.plainText} in plain words, **a ${WORDS.bold} in bold** and [the ${WORDS.link} page](https://example.com/road).\n\nSee https://example.com/${WORDS.url} and /src/${WORDS.path}/notes.ts and \`${WORDS.code}_id\` for more.\n\nThen **one two ${WORDS.inBold} three four** ends.\n\nAt ${WORDS.signs} 4 * 5 and list[0] stay, **some bold** and [a link](https://example.com/sign) too.`;
      message(turnId, "assistant_message", text);
      if (isEnd) continue;
      tool(turnId);
      if (i < 3 || turn % 2 === 0) tool(turnId);
    }
  }
  return { entries, stats };
}

export async function makeChat(client, title, folder) {
  const dir = `${process.env.PROJECTS}/${folder}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/README.md`, "# A made-up project\n");
  const git = (...rest) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t.t", ...rest]);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  const result = await client.createWorkspace({
    source: { kind: "directory", path: dir },
    title,
    agent: {
      provider: "mock",
      model: "e2e-fast-stream",
      modeId: "load-test",
      cwd: dir,
      title,
      initialPrompt: "Start.",
      featureValues: { mockAssistantResponses: ["Started."] },
    },
  });
  if (result.error || !result.agent) throw new Error(JSON.stringify(result).slice(0, 500));
  await client.waitForFinish(result.agent.id, 60_000);
  const serverId = client.getLastServerInfoMessage()?.serverId;
  if (!serverId) throw new Error("the host did not say its server id");
  const workspaceId = result.workspace?.id ?? result.agent.workspaceId;
  return { serverId, agentId: result.agent.id, workspaceId };
}

/** Writes the chat with the host's own timeline code. `create` is for trying it without a host. */
export async function fillChat({ tree, home, agentId, create = false }) {
  const server = `${tree}/packages/server/dist/server/server`;
  const { openDaemonDatabase } = await import(`${server}/database/index.js`);
  const { createStoredAgentTimeline, timelineSchema } = await import(
    `${server}/agent/timeline/index.js`
  );
  const quiet = () => {};
  const logger = { info: quiet, debug: quiet, trace: quiet, warn: console.warn, error: console.error };
  logger.child = () => logger;
  const database = openDaemonDatabase({
    path: `${home}/paseo.db`,
    modules: [timelineSchema],
    logger,
  });
  const timeline = createStoredAgentTimeline(database);
  if (create) await timeline.create({ agentId });
  const { entries, stats } = makeEntries();
  for (let at = 0; at < entries.length; at += 500) {
    const result = await timeline.append({ agentId }, entries.slice(at, at + 500));
    if (result.kind !== "recorded") throw new Error(result.kind);
  }
  stats.rows = (await timeline.describe({ agentId })).size;
  database.close();
  return stats;
}
