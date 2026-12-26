// Lab only. control.mjs <out> <rounds> <variant...>: the app in the iPhone simulator, letters beside a growing reply.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const [out, ...variants] = process.argv.slice(2);
const APP = "sh.paseo.debug";
const world = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const { serverId, chats, agents } = world;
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


const LONG = "A long chat about pictures";
const PILLS = "Many pills";
const quietly = (...args) => { try { simctl(...args); } catch { /* not there */ } };
const picture = (name) => simctl("io", "booted", "screenshot", `${out}/${name}.png`);
let failed = 0;
for (const variant of variants) {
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
  await sleep(10000);
  for (const theme of ["dark", "light"]) {
    simctl("ui", "booted", "appearance", theme);
    await sleep(3000);
    for (const skin of ["bright", "dark", "off"]) {
      const name = (part) => `${part}-${theme}-${skin}-${variant}`;
      const step = async (part, run) => {
        try {
          await run();
          await sleep(2500);
        } catch (error) {
          failed += 1;
          console.log(name(part), "FAILED", error.message.slice(0, 400));
        }
        picture(name(part));
      };
      await ask("skin", { skin });
      await step("end", () => ask("go", { serverId, workspaceId: chats[LONG] }).then(() => sleep(3000)));
      await step("header", () => ask("scroll", { testID: "agent-chat-scroll", x: 0, y: 600 }));
      await step("find", () => ask("find", { serverId, agentId: agents[LONG] }).then(() => sleep(2500)));
      await step("pills", () => ask("go", { serverId, workspaceId: chats[PILLS] }).then(() => sleep(4000)));
      console.log(name("pills"), JSON.stringify(await ask("boxes", { pattern: "^composer-track-scroll$" })));
      await step("pills-middle", () => ask("scroll", { testID: "composer-track-scroll", x: 40, y: 0 }));
    }
  }
}
process.exit(failed ? 1 : 0);
