// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats, agents } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 1 << 26 });
const shell = (command) => adb("shell", command);
const picture = (name) =>
  writeFileSync(
    `${OUT}/${name}.png`,
    execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
  );

const server = new WebSocketServer({ port: 6900, host: "127.0.0.1" });
let phone = null;
let onHello = () => {};
const answers = new Map();
server.on("connection", (socket) => {
  phone = socket;
  socket.on("message", (data) => {
    const message = JSON.parse(String(data));
    if (message.hello) return onHello(true);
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
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 30_000);
  });
/** The screen may still be on its way. */
async function press(testID, left = 30) {
  try {
    return await ask("press", { testID });
  } catch (error) {
    if (left === 0) throw error;
    await sleep(1000);
    return press(testID, left - 1);
  }
}
async function launch() {
  shell(`am force-stop ${APP}`);
  await sleep(1500);
  adb("reverse", "tcp:6900", "tcp:6900");
  adb("reverse", "tcp:6812", "tcp:6812");
  const hello = new Promise((resolve) => (onHello = resolve));
  shell("cmd statusbar collapse");
  shell(`am start -n ${APP}/.MainActivity`);
  if (!(await Promise.race([hello, sleep(90_000)]))) throw new Error("the app never said hello");
  await sleep(6000);
}

const DP = 3;
const box = async (testID, nth = 0) => {
  for (let left = 30; left > 0; left -= 1) {
    const found = (await ask("boxes", { pattern: `^${testID}$` })).filter((b) => b.box?.[3] > 0);
    if (found[nth]) return found[nth].box;
    await sleep(1000);
  }
  throw new Error(`nothing called ${testID}`);
};
/** A finger, not a call into the app. */
/** `left`: that far from its left side, not its middle. */
async function tap(testID, nth, left) {
  const [x, y, w, h] = await box(testID, nth);
  // In the message box the words are at the top and the buttons below them.
  const down = testID === "message-input-root" ? 24 : Math.min(h / 2, 60);
  shell(`input tap ${Math.round((x + (left ?? w / 2)) * DP)} ${Math.round((y + down) * DP)}`);
  await sleep(1500);
}
// FILMS of the send card, by finger.
const post = async (route, body) => {
  const res = await fetch(`http://127.0.0.1:47930${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${route}: ${text}`);
  return JSON.parse(text);
};
mkdirSync("/tmp/files", { recursive: true });
const file = (name, size, fill) => {
  writeFileSync(`/tmp/files/${name}`, typeof size === "number" ? Buffer.alloc(size, fill) : size);
  return `/tmp/files/${name}`;
};
const PDF = file("price-list-december.pdf", 284_000, 1);
const NOTES = file("packing-notes.md", "# Packing notes\n\nOne.\n");
const SHEET = file("a-very-long-file-name-that-nobody-should-ever-give-to-a-real-invoice-2026.xlsx", 1_900_000, 2);
const LONG = Array.from({ length: 20 }, (_, i) => `${i + 1}. The crates left the dock this morning.`).join("\n");
const ids = [];
let manager = "Manager";
const askSend = async (messages, over = {}) => {
  const made = await post("/send", {
    v: 4,
    platform: "wa",
    ref: "15551234567@s.whatsapp.net",
    chat_id: "15551234567@s.whatsapp.net",
    chat_name: "Jordan Lee",
    profile: "personal",
    agent_id: agents[manager],
    at: null,
    job: null,
    messages: messages.map((m) => ({ images: [], files: [], later: [], ...m })),
    ...over,
  });
  ids.push(made.id);
  return made;
};
const keyboardUp = () => shell("dumpsys input_method").includes("mInputShown=true");
const keyboardTop = () => {
  const frames = shell("dumpsys window InputMethod | grep -oE 'touchableRegion=SkRegion\\([^)]*\\)' || true").trim().split("\n")[0];
  return keyboardUp() ? frames : "closed";
};
const type = async (words) => {
  shell(`input text ${words.replaceAll(" ", "%s")}`);
  await sleep(1000);
};
const PARTS =
  "^(send-card|post-card|work-list|work-row|work-row-(open|action)|send-card-(body|main|quiet|extra|edited|file|done|problem|fold|removed)|edit-view(-.*)?|message-input-root|open-question-Q901(-text)?|code-run-(card|command|confirm))$";

let failed = false;
for (const variant of variants) {
  manager = variant === "new" ? "Manager new" : "Manager";
  let started = 0;
  const say = async (name) => {
    const at = started ? `${((Date.now() - started) / 1000).toFixed(1)}s` : "";
    picture(`${variant}-${name}`);
    const rows = await ask("boxes", { pattern: PARTS });
    console.log(variant, name, at, "keyboard", keyboardTop(), JSON.stringify(rows.map(({ id, box: b }) => [id, ...(b ?? [])])));
  };
  /** One film. Its steps are logged with the second they came at. */
  const film = async (name, act) => {
    shell("rm -f /sdcard/film.mp4");
    const recorder = spawn("adb", ["shell", "screenrecord --size 720x1584 --bit-rate 8000000 --time-limit 170 /sdcard/film.mp4"], { stdio: "ignore" });
    const over = new Promise((resolve) => recorder.on("exit", resolve));
    await sleep(1200);
    started = Date.now();
    try {
      await act();
    } catch (error) {
      failed = true;
      console.log(variant, name, "FAILED", error.stack?.slice(0, 500));
      picture(`${variant}-${name}-failed`);
    }
    await sleep(800);
    shell("pkill -INT screenrecord || true");
    await over;
    await sleep(500);
    adb("pull", "/sdcard/film.mp4", `${OUT}/${variant}-${name}.mp4`);
    started = 0;
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(1500);
  };
  const back = async () => {
    if (keyboardUp()) shell("input keyevent 4");
    await sleep(1500);
  };
  const drag = async (testID, dy, ms = 400) => {
    const [x, y, w, h] = await box(testID);
    const cx = Math.round((x + w / 2) * DP);
    const cy = Math.round((y + h / 2) * DP);
    shell(`input swipe ${cx} ${cy} ${cx} ${Math.max(60, cy + dy * DP)} ${ms}`);
    await sleep(1500);
  };
  const has = async (testID) => (await ask("boxes", { pattern: `^${testID}$` })).some((b) => b.box?.[3] > 0);
  const waitFor = async (testID) => {
    await box(testID);
    await sleep(1500);
  };
  const inBoxes = async () => (await ask("texts")).map(({ words }) => words).filter((words) => /MyDraft|Typed|Green/.test(words));
  try {
    shell(`pm uninstall ${APP} || true`);
    adb("install", "-g", `/tmp/apk/${variant}.apk`);
    shell("wm size 1080x2376");
    shell("wm density 480");
    shell("cmd uimode night yes");
    shell("settings put secure show_ime_with_hard_keyboard 1");
    await launch();
    await ask("addHost", { serverId, endpoint: "localhost:6812" });
    await sleep(6000);
    await ask("go", { serverId, workspaceId: chats[manager] });
    await sleep(4000);
    await ask("skin", { skin: "bright" });
    await press("plugin-execution-approval-allow").catch((error) => console.log(String(error).slice(0, 200)));
    // One question for each plugin.
    await sleep(3000);
    await press("plugin-execution-approval-allow").catch((error) => console.log(String(error).slice(0, 200)));
    await sleep(1500);
    await sleep(3000);

    // PILL: both plugins as one pill each, and at most one open card of each.
    const mode = (words) => writeFileSync("/tmp/fake-chat/mode", words);
    const pillBox = async (kind, says, left = 30) => {
      for (; left > 0; left -= 1) {
        const [found] = (await ask("boxes", { pattern: "^$", label: `${says}.*the ${kind}s? of this chat` })).filter((b) => b.box?.[3] > 0);
        if (found) return found;
        await sleep(1000);
      }
      throw new Error(`no pill for the ${kind}s`);
    };
    const tapPill = async (kind, says = "") => {
      const { id, box: [x, y, w, h] } = await pillBox(kind, says);
      console.log(variant, "pill:", id, [x, y, w, h].join(" "));
      shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
      await waitFor(id.includes("Opens the") ? (kind === "post" ? "post-card" : "send-card") : "work-row");
      return id;
    };
    /** It fails, he folds it and taps the pill at once: is the sheet as high as its rows, each time? */
    const failManyTimes = async () => {
      const low = [];
      for (let n = 1; n <= 16; n += 1) {
        await tap("send-card-fold");
        await gone("send-card");
        const { box: [x, y, w, h] } = await pillBox("message", "Not sent");
        shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
        await box("work-row");
        await sleep(900);
        const last = (await ask("boxes", { pattern: "^work-row$" })).at(-1).box;
        if (last[1] + last[3] > 792) {
          low.push(`${n}: ${last.join(" ")}`);
          picture(`${variant}-low-${n}`);
          shell("input keyevent 4");
          await gone("work-list");
          await tapPill("message", "Not sent");
        }
        await tap("work-row-open", 0);
        await waitFor("send-card");
        await sleep(700);
        await tap("send-card-main");
        await sleep(2500);
        await waitFor("send-card");
      }
      console.log(variant, "LISTS too low", low.length, "of 16", low.join(" | "));
    };
    /** Through the list, or at once when the pill stands for one. */
    const openFromPill = async (kind) => {
      if ((await tapPill(kind)).includes("Shows the")) await tap("work-row-open", 0);
      await waitFor(kind === "post" ? "post-card" : "send-card");
    };
    const gone = async (testID, left = 40) => {
      for (; left > 0; left -= 1) {
        if (!(await has(testID))) return;
        await sleep(500);
      }
      throw new Error(`${testID} is still there`);
    };
    const words = async () => (await ask("texts")).filter(({ box: b }) => b[3] > 0).map(({ words: w }) => w);
    const expectWords = async (pattern) => {
      for (let left = 30; left > 0; left -= 1) {
        if ((await words()).some((w) => pattern.test(w))) return;
        await sleep(500);
      }
      throw new Error(`nowhere: ${pattern}`);
    };
    const poster = "Posts new";
    const post3 = (args, agent = poster) => {
      const env = { ...process.env, PASEO_AGENT_ID: agents[agent], POST_CARD_PORT: "47931" };
      const said = execFileSync("python3", ["/tmp/lab/agent-home-post", ...args], { encoding: "utf8", env }).trim();
      console.log(said.slice(0, 160));
      return said;
    };
    writeFileSync("/tmp/their.txt", "Does it run on the Note 8 too?");
    const askPost = (n, text, agent) => {
      writeFileSync(`/tmp/post-${n}.txt`, text);
      post3(["ask", "--site", "xda", "--page", `https://xdaforums.com/t/throwback32.479999${n}/`, "--where", "Throwback32 thread", "--to", `reader${n}`, "--their-words", "/tmp/their.txt", "--text-file", `/tmp/post-${n}.txt`], agent);
    };
    const listOf = (agent) => {
      const all = JSON.parse(post3(["list", "--json"], agent));
      return Array.isArray(all) ? all : all.posts;
    };

    askPost(1, "Yes, it runs on the Note 8. I tested it there last week.");
    askPost(2, "The camera fix is in the next build. I post here when it is up.");
    askPost(3, "Thank you! The battery numbers are in the first post now.");
    await ask("go", { serverId, workspaceId: chats[poster] });
    await waitFor("post-card");
    await sleep(2500);
    await film("p-posts", async () => {
      await say("p1-one-open-two-in-pill");
      await expectWords(/^2 posts wait$/);
      for (let n = 0; n < 3; n += 1) {
        await tap("send-card-main");
        await sleep(1800);
      }
      await gone("post-card");
      await expectWords(/^Agent posts 3$/);
      await say("p2-three-wait-for-the-agent");
      await tapPill("post");
      await say("p3-list");
      await tap("work-row-action", 0);
      await waitFor("post-card");
      await say("p4-cancelled-is-open-again");
      if (await has("work-list")) {
        shell("input keyevent 4");
        await gone("work-list");
      }
      await say("p5-sheet-closed");
      await tap("post-card-ChevronDown");
      await gone("post-card");
      await say("p6-folded");
      await tap("message-input-root");
      await type("MyDraft");
      await say("p7-draft-keyboard");
      await tapPill("post", "Agent posts");
      await say("p8-list-from-keyboard");
      await tap("work-row-open", 0);
      await waitFor("post-card");
      await say("p9-opened-from-list");
      console.log(variant, "the message box still holds:", JSON.stringify(await inBoxes()));
      await tap("post-card-ChevronDown");
    });
    await film("q-post-fails", async () => {
      const ready = listOf(poster).find((p) => p.state === "ready");
      post3(["take", ready.id, "--out", "/tmp/taken"]);
      await expectWords(/^Posting/);
      await say("q1-posting");
      post3(["failed", ready.id, "The forum asked for a new login."]);
      await waitFor("post-card");
      await say("q2-failure-opens");
    });

    const oneFile = [{ text: "Hi Jordan, the new price list for December is here.", files: [PDF] }];
    await askSend(oneFile);
    await askSend([{ text: "Hi Mai, lunch is at twelve." }], { chat_name: "Mai" });
    await askSend([{ text: "See you Friday!" }, { text: "Bring the keys." }], { chat_name: "Bill Turner" });
    await ask("go", { serverId, workspaceId: chats[manager] });
    await waitFor("send-card");
    await sleep(2500);
    await film("s-sends", async () => {
      await say("s1-one-open-two-in-pill");
      await expectWords(/^2 to send$/);
      mode("slow,ok");
      await tap("send-card-main");
      await say("s2-first-under-way");
      await tap("send-card-fold");
      await say("s3-next-one-folded-too");
      if (await has("send-card")) await tap("send-card-fold");
      await tapPill("message");
      await say("s4-list");
      shell("input keyevent 4");
      await gone("work-list");
      await sleep(16_000);
      await say("s5-first-is-out");
      mode("blocked");
      await openFromPill("message");
      await tap("send-card-main");
      await expectWords(/Not sent\. WhatsApp said no/);
      await say("s6-failure-opens");
      await failManyTimes();
      await tap("send-card-fold");
      await gone("send-card");
      await openFromPill("message");
      await tap("send-card-main");
      await sleep(3500);
      await expectWords(/Not sent\. WhatsApp said no/);
      await say("s6b-fails-again-and-opens-again");
      mode("ok");
      await tap("send-card-main");
      await sleep(2500);
      await say("s7-sent");
    });
    mode("ok");
    for (const id of ids.splice(0)) await post("/withdraw", { profile: "personal", id }).catch(() => {});
    await gone("send-card");

    await sleep(1500);
    await film("w-another-chat-and-back", async () => {
      mode("blocked,ok");
      await askSend([{ text: "The older one." }], { chat_name: "Bill Turner", at: Date.now() / 1000 + 14 });
      await waitFor("send-card");
      await sleep(1800);
      await tap("send-card-main");
      await gone("send-card");
      await askSend([{ text: "The newer one." }], { chat_name: "Mai" });
      await waitFor("send-card");
      await say("w1-newer-is-open");
      await pillBox("message", "Not sent");
      const names = async () => (await words()).filter((text) => /^The (older|newer) one/.test(text)).join(", ");
      await say("w2-older-came-back");
      console.log(variant, "open before:", await names());
      await ask("go", { serverId, workspaceId: chats[poster] });
      await sleep(4000);
      await say("w3-other-chat");
      await ask("go", { serverId, workspaceId: chats[manager] });
      await waitFor("send-card");
      await sleep(1500);
      await say("w4-back");
      await sleep(22_000);
      await say("w5-one-tick-later");
      console.log(variant, "open after:", await names());
    });
    mode("ok");
    // The newer one is taken back, so the older one that failed comes up. Only he can put that away.
    for (const id of ids.splice(0)) await post("/withdraw", { v: 2, profile: "personal", id });
    await expectWords(/Not sent\. WhatsApp said no/);
    await sleep(1800);
    await tap("send-card-quiet");
    await gone("send-card");
    await sleep(1500);

    await askSend(oneFile, { at: Date.now() / 1000 + 6 * 3600 });
    await waitFor("send-card");
    await sleep(1500);
    await film("t-later-and-a-post", async () => {
      await tap("send-card-main");
      await gone("send-card");
      await say("t1-goes-out-later");
      askPost(4, "The new build is up. The link is in the first post.", manager);
      await waitFor("post-card");
      await sleep(1500);
      await say("t2-post-asks");
      await tap("send-card-main");
      await gone("post-card");
      await say("t3-four-pills");
      await tapPill("message", "Send [0-9]");
      await say("t4-list-with-cancel");
      await tap("work-row-action", 0);
      await waitFor("send-card");
      if (await has("work-list")) {
        shell("input keyevent 4");
        await gone("work-list");
      }
      await say("t5-asks-again");
      askPost(5, "One more thing: the old link is gone.", manager);
      await sleep(4000);
      await say("t6-post-waits-in-its-pill");
      if (await has("post-card")) throw new Error("two cards are open");
      await tap("send-card-fold");
      await gone("send-card");
      await sleep(1500);
      await say("t7-folded-and-nothing-jumps-up");
      if (await has("post-card")) throw new Error("the post came up on a fold");
      await openFromPill("post");
      await openFromPill("message");
      await say("t8-his-tap-takes-the-place");
      if (await has("post-card")) throw new Error("two cards are open");
      await tap("send-card-main");
      await waitFor("post-card");
      await say("t9-sent-and-the-post-comes");
      await tap("post-card-ChevronDown");
      await gone("post-card");
    });
    await film("v-comes-while-he-types", async () => {
      await tap("message-input-root");
      await type("MyDraft");
      await say("v1-typing");
      await askSend([{ text: "The truck is ten minutes late today." }], { chat_name: "Mai" });
      await sleep(4000);
      await say("v2-send-waits-in-the-pill");
      if (await has("send-card")) throw new Error("a card opened while he types");
      await type(" goes on");
      await back();
      await waitFor("send-card");
      await say("v3-keyboard-down-and-it-opens");
      await tap("send-card-fold");
      await gone("send-card");
      await tap("message-input-root");
      await say("v4-typing-again");
      await openFromPill("message");
      await say("v5-his-tap-opens-it-at-once");
      console.log(variant, "the message box still holds:", JSON.stringify(await inBoxes()));
      await back();
    });
    if (!(await has("send-card"))) await openFromPill("message");

    await ask("setting", { uiBaseFontSize: 18 });
    await launch();
    await ask("go", { serverId, workspaceId: chats[manager] });
    await waitFor("send-card");
    await film("u-text-18", async () => {
      await say("u1-open");
      await tap("send-card-fold");
      await gone("send-card");
      await say("u2-pills");
      await say("u3-both-plugins");
      await ask("go", { serverId, workspaceId: chats[poster] });
      await sleep(4000);
      await say("u4-posts-chat");
      await tapPill("post", "Agent posts|Posting");
      await say("u5-posts-list");
    });
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 700));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
