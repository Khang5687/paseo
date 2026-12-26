// Lab only. control.mjs <out> <rounds> <variant...>: the app in the iPhone simulator, letters beside a growing reply.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const [out, rounds, ...variants] = process.argv.slice(2);
const APP = "sh.paseo.debug";
const world = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const { serverId, made: chats } = world;
const simctl = (...args) =>
  execFileSync("xcrun", ["simctl", ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
const answers = new Map();
server.on("connection", (socket) => {
  phone = socket;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello !== undefined) return onHello(performance.now());
    if (message.cold) return;
    const answer = answers.get(message.id);
    answers.delete(message.id);
    if (message.error) answer?.reject(new Error(message.error));
    else answer?.resolve(message.value);
  });
});
let nextId = 1;
const ask = (name, args) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    answers.set(id, { resolve, reject });
    phone.send(JSON.stringify({ id, name, args }));
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 60_000);
  });

const LETTERS = "thequickbrownfoxjumpsoverthelazyd";
const PARTS = [
  ["reply-none", null],
  ["reply-20", "one reply of 10 lines"],
  ["reply-400", "one reply of 400 lines"],
  ["reply-code-20", "one reply of 10 code lines"],
  ["reply-code-400", "one reply of 400 code lines"],
  ["reply-list-20", "one reply of 10 list items"],
  ["reply-list-400", "one reply of 400 list items"],
  ["reply-table-20", "one reply of 10 table rows"],
  ["reply-table-100", "one reply of 100 table rows"],
];
const asked = (process.env.PARTS ?? "").split(" ").filter(Boolean);
const parts = asked.length ? PARTS.filter(([part]) => asked.includes(part)) : PARTS;
const at = (list, share) => [...list].sort((a, b) => a - b)[Math.floor(list.length * share)];
const results = [];
let pictures = 0;
const picture = (name) => simctl("io", "booted", "screenshot", `${out}/${name}-${pictures++}.png`);

async function type(variant, part, workspaceId) {
  await ask("go", { serverId, workspaceId });
  await sleep(5000);
  await ask("focus", { chat: `workspace-deck-entry-${serverId}:${workspaceId}` });
  await sleep(2500);
  rmSync("/tmp/lab-typed.json", { force: true });
  const typing = ask("typed", { ms: 9500 });
  writeFileSync("/tmp/lab-type", `${LETTERS} 200`);
  const js = await typing;
  picture(`${variant}-${part}`);
  for (let time = 0; !existsSync("/tmp/lab-typed.json") && time < 100; time += 1) await sleep(200);
  const typed = JSON.parse(readFileSync("/tmp/lab-typed.json", "utf8"));
  await sleep(2500);
  if (typed.text !== LETTERS)
    throw new Error(`${part}: the box ${typed.box} holds "${typed.text}"`);
  results.push({ variant, part, js, ...typed });
  const longest = Math.max(...typed.turns);
  console.log(
    variant,
    part,
    `letter ${at(typed.letters, 0.5)} / ${at(typed.letters, 0.9)} ms, turns ${typed.turns.length}, longest ${longest} ms, main thread ${Math.round(typed.cpu)} ms`,
  );
}

const quietly = (...args) => {
  try {
    simctl(...args);
  } catch {
    // Nothing to end or remove.
  }
};
async function session(variant) {
  quietly("terminate", "booted", APP);
  quietly("uninstall", "booted", APP);
  simctl("install", "booted", `/tmp/apps/${variant}.app`);
  const hello = new Promise((resolve) => (onHello = resolve));
  simctl("launch", "booted", APP);
  if (!(await Promise.race([hello, sleep(120_000)]))) {
    picture(`${variant}-nohello`);
    throw new Error("the app never said hello");
  }
  await sleep(5000);
  await ask("addHost", { serverId, endpoint: "localhost:6812" });
  await sleep(8000);
  await ask("go", { serverId, workspaceId: chats[3].workspaceId });
  await sleep(8000);
  picture(`${variant}-home`);
  const { DaemonClient } = await import(`${process.cwd()}/packages/client/dist/daemon-client.js`);
  for (let time = 0; time < 3; time += 1)
    for (const [index, [part, prompt]] of parts.entries()) {
      const { agentId, workspaceId } = world.streams[index % world.streams.length];
      // One per try: the host ends a link that this script leaves alone for a minute.
      const client = new DaemonClient({
        url: "ws://127.0.0.1:6812/ws",
        clientId: `speed-${Date.now()}`,
        clientType: "cli",
        appVersion: "0.99.0",
        reconnect: { enabled: false },
      });
      await client.connect();
      try {
        if (prompt) {
          await client.sendAgentMessage(agentId, `Write ${prompt}`);
          await sleep(4000);
        }
        await type(variant, part, workspaceId);
        if (part === "reply-code-20" && time === 0) {
          rmSync("/tmp/lab-blocks-done", { force: true });
          writeFileSync("/tmp/lab-blocks", "");
          for (let wait = 0; !existsSync("/tmp/lab-blocks-done") && wait < 150; wait += 1)
            await sleep(200);
          console.log(variant, "blocks:", readFileSync("/tmp/lab-blocks-done", "utf8"));
          for (const name of ["grown", "open", "once"])
            if (existsSync(`/tmp/lab-block-${name}.png`))
              copyFileSync(`/tmp/lab-block-${name}.png`, `${out}/${variant}-block-${name}.png`);
        }
      } catch (error) {
        console.log(variant, part, "failed:", error.message);
        picture(`${variant}-${part}-failed`);
      }
      await client.cancelAgent(agentId).catch((error) => console.log("cancel:", error.message));
      await client.close();
      await sleep(1500);
      writeFileSync(`${out}/results.json`, JSON.stringify(results));
    }
}

for (let round = 0; round < Number(rounds); round += 1)
  for (const variant of round % 2 ? variants.toReversed() : variants)
    await session(variant).catch((error) => console.log(variant, "session failed:", error.message));

console.log("\n| app | beside | tries | letters | middle ms | 9 of 10 ms | longest turn ms | main thread ms |");
console.log("|---|---|---|---|---|---|---|---|");
for (const variant of variants)
  for (const [part] of PARTS) {
    const tries = results.filter((result) => result.variant === variant && result.part === part);
    if (!tries.length) continue;
    const letters = tries.flatMap((result) => result.letters);
    const longest = at(tries.map((result) => Math.max(...result.turns)), 0.5);
    const cpu = Math.round(at(tries.map((result) => result.cpu), 0.5));
    console.log(
      `| ${variant} | ${part} | ${tries.length} | ${letters.length} | ${at(letters, 0.5)} | ${at(letters, 0.9)} | ${longest} | ${cpu} |`,
    );
  }
process.exit(results.length ? 0 : 1);
