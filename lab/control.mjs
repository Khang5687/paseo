// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
  "^(send-card|send-card-(line|body|main|quiet|extra|edited|file|done|problem|fold|removed)|edit-view(-.*)?|message-input-root|send-card-(rewritten|note|new)|post-card-(rewritten|note|braces)|send-card-(edit-to|edit-cc|edit-subject|add-cc|answers|mail-[A-Za-z]+)|learn-switch|send-card-Undo|post-card|post-card-edited|open-question-Q901(-text)?|code-run-(card|command|confirm))$";

// "Learn from this": the switch by finger, and what it leaves in the file.
const kept = () => {
  const path = `${process.env.HOME}/.local/share/owner-edits/edits.jsonl`;
  if (!existsSync(path)) return [];
  copyFileSync(path, `${OUT}/edits.jsonl`);
  const mode = (at) => (statSync(at).mode & 0o777).toString(8);
  console.log("modes", mode(dirname(path)), mode(path));
  return readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)).map(({ source, to, agentText, ownText }) => [source, to, agentText, ownText]);
};
const expectKept = (count, name) => {
  const now = kept();
  console.log(name, now.length === count ? "OK" : "WRONG", `${now.length} kept`, JSON.stringify(now.at(-1) ?? null));
  if (now.length !== count) throw new Error(`${name}: ${now.length} kept, not ${count}`);
};
const flip = async () => {
  const [, , w] = await box("learn-switch");
  await tap("learn-switch", 0, w - 38);
};
const tapWords = async (words) => {
  for (let left = 10; left > 0; left -= 1) {
    const found = (await ask("texts")).find((one) => (words instanceof RegExp ? words.test(one.words) : one.words === words) && one.box[3] > 0 && one.box[1] > 60 && one.box[1] < 740);
    if (found) {
      const [x, y, w, h] = found.box;
      shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
      return sleep(1500);
    }
    shell("input swipe 540 1700 540 1100 300");
    await sleep(1000);
  }
  throw new Error(`no words ${words}`);
};
async function learn({ variant, say, film, has, waitFor, back }) {
  const change = async (words, nth) => {
    await tap("send-card-edit", nth);
    await type(words);
    await tap("edit-view-Done");
    await sleep(800);
  };
  const open = async (testID) => {
    await sleep(2500);
    if (!(await has(testID))) await tap("send-card-line");
    await waitFor(testID);
  };
  /** A send that goes on without him has no open card: over its pill, and the list when it opens one. */
  const openFromPill = async () => {
    if (await has("send-card")) return;
    await tapWords(/^Send (after job|soon|in |at |\d)/);
    if (!(await has("send-card"))) await tap("work-row-open");
    await waitFor("send-card");
  };
  const one = [{ text: "Hi Jordan, the new price list for December is here.", files: [PDF] }];

  await askSend(one);
  await waitFor("send-card");
  await film("i-learn", async () => {
    await say("i1-open");
    if (await has("learn-switch")) throw new Error("a switch on a card he did not change");
    await change(" Thx");
    await say("i2-changed-on");
    await flip();
    await say("i3-off");
    await tap("send-card-Undo");
    if (await has("learn-switch")) throw new Error("a switch after Undo");
    await say("i4-undone");
    await change(" Cheers");
    await say("i5-changed-still-off");
    await flip();
    await say("i6-on");
    await tap("send-card-main");
    await sleep(3500);
    await say("i7-sent");
    expectKept(1, "sent with the switch on");
  });

  await askSend(one);
  await open("send-card");
  await film("j-learn-off", async () => {
    await change(" Not this");
    await flip();
    await say("j1-off");
    await tap("send-card-main");
    await sleep(3500);
    expectKept(1, "sent with the switch off");
  });

  await askSend(one);
  await open("send-card");
  await film("k-only-a-file-off", async () => {
    await tap("send-card-edit");
    await tap("edit-view-chip-X");
    await tap("edit-view-Done");
    await say("k1-file-off");
    if (await has("learn-switch")) throw new Error("a switch for a file he took off");
    await change(" Thx");
    await say("k2-file-off-and-words");
    await tap("send-card-main");
    await sleep(3500);
    expectKept(2, "words and a file");
  });

  await askSend([{ text: "Hi Mai, the report is ready.", files: [PDF] }, { text: "See you Friday!" }, { text: "Bring the keys." }], { chat_name: "Mai" });
  await open("send-card");
  await film("l-several", async () => {
    await change(" At nine", 1);
    await say("l1-second-changed");
    await flip();
    await say("l2-off");
    await flip();
    await tap("send-card-main");
    await sleep(9000);
    await say("l3-sent");
    expectKept(3, "one of three");
  });

  const { id } = await askSend([{ text: "Hi Jordan, the total is {total}.", files: [] }], { job: { sentence: null, wait: 40 } });
  await open("send-card");
  await film("m-early-yes", async () => {
    await change(" Thx");
    await say("m1-changed");
    await tap("send-card-main");
    await sleep(2000);
    await say("m2-yes-given");
    await openFromPill();
    await say("m3-open-again");
    await post("/fill", { v: 4, profile: "personal", id, values: { total: "12.4M" }, files: [], refused: null, give_up: null });
    await sleep(6000);
    await openFromPill();
    await say("m4-counts-down");
    await flip();
    await say("m5-off-still-counts-down");
    await flip();
    await tap("send-card-quiet"); // Send now
    await sleep(4000);
    await say("m6-sent");
    expectKept(4, "an early yes");
  });

  const promise = await askSend([{ text: "Hi Jordan, here is the chart.", files: [NOTES], later: ["chart.png"] }], { job: { sentence: null, wait: 40 } });
  await open("send-card");
  await film("r-picture-later", async () => {
    await say("r1-promised");
    await tap("send-card-main");
    await sleep(2000);
    const handIn = (path) => post("/fill", { v: 4, profile: "personal", id: promise.id, values: {}, files: [path], refused: null, give_up: null });
    file("chart.png", "no picture");
    const no = await handIn("/tmp/files/chart.png").then(() => "taken", String);
    console.log("a fake picture:", no);
    if (!no.includes("no PNG or JPEG")) throw new Error("a fake picture was taken");
    copyFileSync(`${OUT}/${variant}-r1-promised.png`, "/tmp/files/chart.png");
    await handIn("/tmp/files/chart.png");
    await sleep(6000);
    await openFromPill();
    await say("r2-counts-down");
    await tap("send-card-quiet"); // Send now
    await sleep(4000);
    console.log("last sent:", readFileSync("/tmp/fake-chat/sent.jsonl", "utf8").trim().split("\n").at(-1));
  });

  const poster = variant === "new" ? "Posts new" : "Posts";
  const command = (...args) => {
    const env = { ...process.env, PASEO_AGENT_ID: agents[poster], POST_CARD_PORT: "47931" };
    const out = execFileSync("python3", ["/tmp/lab/agent-home-post", ...args], { encoding: "utf8", env, cwd: "/tmp/files" }).trim();
    console.log(out.slice(0, 300));
    return out;
  };
  writeFileSync("/tmp/their.txt", "Does it run on the Note 8 too?");
  writeFileSync("/tmp/post.txt", "Yes, it runs on the Note 8. I tested it there last week.");
  const asked = command("ask", "--site", "xda", "--page", "https://xdaforums.com/t/throwback32.4799999/", "--where", "Throwback32 thread", "--text-file", "/tmp/post.txt", "--to", "yaros1av", "--their-words", "/tmp/their.txt");
  await ask("go", { serverId, workspaceId: chats[poster] });
  await waitFor("post-card");
  await sleep(3000);
  await film("n-post", async () => {
    await say("n1-open");
    if (await has("learn-switch")) throw new Error("a switch on a post he did not change");
    await tap("post-card-edit");
    await type(" Have fun");
    await tap("edit-view-Done");
    await sleep(800);
    await say("n2-changed-on");
    await flip();
    await say("n3-off");
    await flip();
    await say("n4-on");
    await tap("send-card-main");
    await sleep(2500);
    await say("n5-yes-given");
    expectKept(4, "a post that is not out yet");
    const postId = asked.match(/\bpost ([\w-]+)/)?.[1] ?? asked.match(/[0-9a-f]{6,}/)?.[0];
    const taken = command("take", postId, "--out", `/tmp/taken-${postId}`);
    writeFileSync("/tmp/page.txt", "Yes, it runs on the Note 8. I tested it there last week. Have fun");
    if (!taken.includes("Have fun")) console.log("take did not say his words");
    command("done", postId, "--link", "https://xdaforums.com/t/throwback32.4799999/post-1", "--read-back", "/tmp/page.txt");
    await sleep(2000);
    expectKept(5, "a post that is out");
  });

  await ask("route", { path: `/settings/hosts/${serverId}/plugins/chatbridge-approve/sends` });
  await sleep(5000);
  await film("o-settings", async () => {
    await say("o1-settings");
    await tapWords("Delete all");
    await say("o2-sure");
    await tapWords("Yes, delete all");
    await sleep(1500);
    await say("o3-deleted");
    if (existsSync(`${process.env.HOME}/.local/share/owner-edits/edits.jsonl`)) throw new Error("the file is still there");
  });

  await ask("setting", { uiBaseFontSize: 18 });
  await launch();
  await ask("go", { serverId, workspaceId: chats[manager] });
  await sleep(5000);
  await askSend(one);
  await open("send-card");
  await film("p-text-18", async () => {
    await change(" Thx");
    await say("p1-changed");
    await flip();
    await say("p2-off");
  });
  await ask("skin", { skin: "off" });
  shell("cmd uimode night no");
  await sleep(3000);
  await say("p3-light-no-picture");
}

// A note in {braces}: the agent edits, the card comes back.
const typeRaw = async (words) => {
  for (const part of words.match(/.{1,40}/g)) shell(`input text '${part.replaceAll(" ", "%s")}'`);
  await sleep(1200);
};
const lastSent = () => JSON.parse(readFileSync("/tmp/fake-chat/sent.jsonl", "utf8").trim().split("\n").at(-1));
const expectSent = (text) => {
  const { text: sent } = lastSent();
  console.log("sent:", sent === text ? "OK" : "WRONG", JSON.stringify(sent));
  if (sent !== text) throw new Error(`sent other words: ${sent}`);
};
async function notes({ variant, say, film, has, waitFor, back }) {
  const START = "Hi Jordan, the crates left the dock this morning. The new price list for December is in the file.";
  const one = [{ text: START, files: [PDF] }];
  const handIn = (id, text, round = 1, message = null) => post("/rewrite", { v: 2, profile: "personal", id, message, round, text });
  const need = async (testID) => {
    if (!(await has(testID))) throw new Error(`no ${testID}`);
  };
  const fromPill = async (words) => {
    if (await has("send-card")) return;
    await tapWords(words);
    if (!(await has("send-card"))) await tap("work-row-open");
    await waitFor("send-card");
  };

  const first = await askSend(one);
  await waitFor("send-card");
  await film("s-by-hand-then-chip", async () => {
    await say("s1-open");
    await tap("send-card-edit");
    await say("s2-edit");
    await typeRaw(" {i may send something here, make it shorter if needed)");
    await say("s3-note-by-hand");
    await tap("edit-view-Done");
    await sleep(2500);
    await say("s4-with-the-agent");
    await fromPill(/^Agent edits/);
    await say("s5-with-the-agent-open");
    const no = await handIn(first.id, `${START} {still}`).then(() => "taken", String);
    if (!no.includes("still holds")) throw new Error(no);
    await handIn(first.id, "Hi Jordan, the crates left this morning. The December price list is in the file, and more may follow.");
    await sleep(3000);
    await waitFor("send-card-main");
    await say("s6-back-with-marks");
    await tap("send-card-Undo");
    await say("s7-undone");
    await tap("send-card-Undo");
    await say("s8-undo-undone");
    await tap("send-card-edit");
    await tap("edit-view-note");
    await say("s9-chip");
    await typeRaw("add a greeting");
    await say("s10-chip-typed");
    await back();
    await say("s11-note-on-the-card");
    await tap("send-card-main");
    await sleep(2500);
    await say("s12-with-the-agent-again");
    const done = "Hi Jordan, the crates left this morning. The December price list is in the file, and more may follow. Have a good week!";
    await handIn(first.id, done, 2);
    await sleep(3000);
    await waitFor("send-card-main");
    await say("s13-back-again");
    await tap("send-card-main");
    await sleep(4000);
    await say("s14-sent");
    expectSent(done);
  });

  await askSend(one);
  await waitFor("send-card");
  await film("t-as-it-is-and-take-back", async () => {
    await tap("send-card-edit");
    await tap("edit-view-note");
    await typeRaw("price");
    await tap("edit-view-Done");
    await sleep(2000);
    await fromPill(/^Agent edits/);
    await say("t1-with-the-agent");
    await tap("send-card-Take it back");
    await sleep(1500);
    await say("t2-taken-back");
    await tap("send-card-quiet");
    await say("t3-asks-once-more");
    await tap("send-card-quiet");
    await say("t4-not-now");
    await tap("send-card-quiet");
    await sleep(1200);
    await tap("send-card-main");
    await sleep(4000);
    await say("t5-sent-as-it-is");
    expectSent(`${START} {price}`);
  });

  const set = await askSend([{ text: "Hi Mai, the report is ready." }, { text: "See you Friday!" }], { chat_name: "Mai" });
  await waitFor("send-card");
  await film("u-several", async () => {
    await tap("send-card-edit", 1);
    await tap("edit-view-note");
    await typeRaw("name the hour");
    await say("u1-second-noted");
    await tap("edit-view-Done");
    await say("u2-on-the-card");
    await tap("send-card-main");
    await sleep(2500);
    await handIn(set.id, "See you Friday at nine!", 1, 2);
    await sleep(3000);
    await waitFor("send-card-main");
    await say("u3-back");
    await tap("send-card-main");
    await sleep(7000);
    expectSent("See you Friday at nine!");
  });

  await askSend(one, { at: Math.floor(Date.now() / 1000) + 3 * 3600 });
  await waitFor("send-card");
  await film("y-later-as-it-is", async () => {
    await say("y1-open");
    await tap("send-card-edit");
    await tap("edit-view-note");
    await typeRaw("price");
    await back();
    await say("y2-on-the-card");
    await tap("send-card-quiet");
    await say("y3-asks-with-the-time");
    await sleep(1200);
    await tap("send-card-main");
    await sleep(2500);
    await say("y4-planned");
  });

  const poster = variant === "new" ? "Posts new" : "Posts";
  const command = (...args) => {
    const env = { ...process.env, PASEO_AGENT_ID: agents[poster], POST_CARD_PORT: "47931" };
    const out = execFileSync("python3", ["/tmp/lab/agent-home-post", ...args], { encoding: "utf8", env, cwd: "/tmp/files" }).trim();
    console.log(out.slice(0, 300));
    return out;
  };
  const words = (name, text) => {
    writeFileSync(`/tmp/files/${name}`, text);
    return name;
  };
  const askPost = (text) =>
    /post ([0-9a-f]{8})/.exec(command("ask", "--site", "xda", "--page", "https://xdaforums.com/t/throwback32.4799999/", "--where", "Throwback32 thread", "--text-file", words("post.txt", text), "--to", "yaros1av", "--their-words", words("their.txt", "Does it run on the Note 8 too?")))[1];
  const POST = "Yes, it runs on the Note 8. I tested it there last week.";
  const postId = askPost(POST);
  await ask("go", { serverId, workspaceId: chats[poster] });
  await waitFor("post-card");
  await sleep(3000);
  await film("v-post", async () => {
    await tap("post-card-edit");
    await say("v1-edit");
    await typeRaw(" {say which version)");
    await say("v2-note-by-hand");
    await tap("edit-view-Done");
    await sleep(2500);
    await say("v3-with-the-agent");
    await tapWords(/^Agent edits/);
    if (!(await has("post-card"))) await tap("work-row-open");
    await waitFor("post-card");
    await say("v4-with-the-agent-open");
    command("edit", postId, "--text-file", words("edit.txt", "Yes, version 2.1 runs on the Note 8. I tested it there last week."));
    await sleep(3000);
    await say("v5-back-with-marks");
    await tapWords(/^Changes are marked/);
    await say("v6-old-words");
    await tap("post-card-edit");
    await tap("edit-view-note");
    await typeRaw("thank him");
    await say("v7-chip-typed");
    await back();
    await say("v8-note-on-the-card");
    await tap("send-card-quiet");
    await say("v9-asks-once-more");
    await tap("send-card-quiet");
    await sleep(1200);
    await tap("send-card-main");
    await sleep(2500);
    command("edit", postId, "--round", "2", "--text-file", words("edit.txt", "Thanks for asking! Version 2.1 runs on the Note 8. I tested it there last week."));
    await sleep(3000);
    await say("v10-back-again");
    await tap("send-card-main");
    await sleep(2500);
    await say("v11-yes-given");
    const taken = command("take", postId, "--out", `/tmp/taken-${postId}`);
    if (!taken.includes("Thanks for asking! Version 2.1 runs")) throw new Error("other words were handed out");
  });

  await ask("setting", { uiBaseFontSize: 18 });
  await launch();
  const big = askPost("Text at eighteen. It runs on the Note 8.");
  await ask("go", { serverId, workspaceId: chats[poster] });
  await waitFor("post-card");
  await sleep(3000);
  await film("w-post-18", async () => {
    await tap("post-card-edit");
    await tap("edit-view-note");
    await typeRaw("say which version it was that I tested there");
    await say("w1-edit");
    await back();
    await say("w2-on-the-card");
  });
  command("cancel", big);
  await ask("go", { serverId, workspaceId: chats[manager] });
  await sleep(5000);
  const last = await askSend(one);
  await waitFor("send-card");
  await film("x-send-18", async () => {
    await tap("send-card-edit");
    await tap("edit-view-note");
    await typeRaw("say when the crates arrive");
    await say("x1-edit");
    await back();
    await say("x2-on-the-card");
    await tap("send-card-main");
    await sleep(2500);
    await say("x3-with-the-agent");
    await handIn(last.id, "Hi Jordan, the crates left the dock this morning and arrive on Friday. The new price list for December is in the file.");
    await sleep(3000);
    await waitFor("send-card-main");
    await say("x4-back");
  });
  await ask("skin", { skin: "off" });
  shell("cmd uimode night no");
  await sleep(3000);
  await say("x5-light-no-picture");
  await need("send-card");
}

// An email: each part under the real keyboard, a wrong address, the send, a note in the subject, and once in text 18.
async function email({ variant, say, film, has, waitFor, back, drag }) {
  const BOX = "fretztoolsvietnam@gmail.com";
  const box = "/tmp/lab-home/plugin-data/chatbridge-approve/mail/vn";
  mkdirSync(box, { recursive: true });
  writeFileSync(`${box}/box.json`, JSON.stringify({ address: BOX, kind: "gmail", signature: { text: "Ken Nguyen\nFretz Tools Vietnam\n+84 900 000 000" } }));
  const thread = {
    ...{ id: "19a2f0", from: "Mai Tran <mai.tran@example.com>", at: Math.floor(Date.now() / 1000) - 26 * 3600 },
    text: "Dear Ken,\n\nCan you send me the new price list before the weekend? We also need to know when the crates leave.\n\nMai",
  };
  const FIVE = ["an.le@example.com", "warehouse.saigon@example.com", "bao.pham.accounting@long-company-name.example.com", "ken@example.com", "tuan@example.com"];
  const SUBJECT = "Price list for January 2027, the two changes you asked for, and the packing notes for the crates";
  const LETTER = "Hi Mai,\n\nThank you for your mail. The new price list for January is in the files, with the two changes you asked for.\n\nThe crates leave the dock on Friday, so they should be with you on Tuesday.\n\nBest,";
  const askMail = async (subject, mail = {}, files = [], over = {}) => {
    const made = await askSend([{ text: `Subject: ${subject}\n\n${LETTER}`, files }], {
      ...{ v: 5, platform: "email", ref: "vn", chat_id: BOX, chat_name: null },
      mail: { to: ["mai.tran@example.com"], cc: [], thread: null, ...mail },
      ...over,
    });
    await sleep(2500);
    if (!(await has("send-card"))) await tap("send-card-line");
    await waitFor("send-card");
    return made;
  };
  const lastSent = () => readFileSync("/tmp/fake-chat/sent.jsonl", "utf8").trim().split("\n").at(-1);
  const need = async (testID, there = true) => {
    if ((await has(testID)) !== there) throw new Error(`${testID} is ${there ? "not there" : "there"}`);
  };
  const enter = () => shell("input keyevent 66");
  /** The text is taller than the card: a tap that has to scroll first can miss. */
  const openText = async () => {
    await tap("send-card-edit");
    if (!(await has("edit-view"))) await tap("send-card-edit");
    await waitFor("edit-view");
    await sleep(3000);
  };

  await askMail(SUBJECT, { cc: FIVE, thread }, [PDF, NOTES, SHEET]);
  await film("y-email", async () => {
    await say("y1-open");
    await tap("send-card-edit-cc");
    await say("y2-edit-cc");
    await tap("edit-view-Cancel");
    await tap("send-card-edit-to");
    await say("y3-edit-to");
    enter();
    await type("mia@example");
    await say("y4-second-address");
    await tap("edit-view-Done");
    await say("y5-wrong-address");
    await tap("send-card-main");
    await sleep(1500);
    await need("send-card-main");
    await tap("send-card-edit-to");
    await type(".com");
    await tap("edit-view-Done");
    await say("y6-right-address");
    await drag("send-card-body", -120);
    await tap("send-card-edit-subject");
    await say("y7-edit-subject");
    await type(" now");
    await tap("edit-view-Done");
    await say("y8-subject-changed");
    await drag("send-card-body", -260);
    await say("y9-scrolled");
    await openText();
    await say("y10-edit-text");
    await type(" Ken");
    await say("y11-typed");
    await tap("edit-view-Done");
    await drag("send-card-body", -400);
    await say("y12-the-end");
    await tap("send-card-main");
    await sleep(4000);
    await say("y13-sent");
    console.log("sent:", lastSent());
    if (!lastSent().includes("mia@example.com")) throw new Error("the new address did not go out");
  });

  await askMail("Price list for January");
  await film("z-email-note", async () => {
    await say("z1-plain");
    await tap("send-card-add-cc");
    await say("z2-add-cc");
    await type("an.le@example.com");
    await back();
    await say("z3-keyboard-closed");
    await tap("send-card-edit-subject");
    await type(" {add the year}");
    await say("z4-note-in-subject");
    await tap("edit-view-Done");
    await sleep(1500);
    await say("z5-after");
  });

  await ask("setting", { uiBaseFontSize: 18 });
  await launch();
  await ask("go", { serverId, workspaceId: chats[manager] });
  await sleep(5000);
  await ask("skin", { skin: "off" });
  shell("cmd uimode night no");
  await sleep(3000);
  await askMail(SUBJECT, { cc: FIVE, thread }, [PDF, NOTES, SHEET]);
  await film("w-email-18", async () => {
    await say("w1-open");
    await drag("send-card-body", -250);
    await say("w1-scrolled");
    await tap("send-card-edit-subject");
    await say("w2-edit-subject");
    await tap("edit-view-Cancel");
    await drag("send-card-body", 250);
    await tap("send-card-edit-cc");
    await say("w3-edit-cc");
    await tap("edit-view-Cancel");
    await drag("send-card-body", -300);
    await say("w4-scrolled");
    await drag("send-card-body", -300);
    await openText();
    await say("w5-edit-text");
    await tap("edit-view-Cancel");
  });
}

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

    // What the variant before this one left.
    for (const id of ids.splice(0)) await post("/withdraw", { profile: "personal", id }).catch(() => {});
    if (process.env.CASES === "learn") {
      await learn({ variant, say, film, has, waitFor, back });
      continue;
    }
    if (process.env.CASES === "email") {
      await email({ variant, say, film, has, waitFor, back, drag });
      continue;
    }
    if (process.env.CASES === "notes") {
      await notes({ variant, say, film, has, waitFor, back });
      continue;
    }
    const oneFile = [{ text: "Hi Jordan, the new price list for December is here.", files: [PDF] }];
    await askSend(oneFile);
    await waitFor("send-card");
    await film("a-one-file", async () => {
      await say("a1-open");
      await openText();
      await say("a2-edit");
      await type(" Typed words.");
      await say("a3-typed");
      await drag("edit-view-input", -120);
      await say("a4-dragged-up");
      await drag("edit-view-chips", 100);
      await say("a5-dragged-down");
      if (await has("edit-view")) {
        await back();
      } else {
        await tap("send-card-line");
      }
      await say("a6-keyboard-closed");
      await drag("send-card-details", 160, 250);
      await say("a7-folded");
      if (await has("send-card-line")) await tap("send-card-line");
      await say("a8-open-again");
      await openText();
      await tap("edit-view-chip-X");
      await say("a9-file-off");
      await tap("edit-view-Done");
      await say("a10-done");
      await openText();
      await tap("edit-view-chip-Undo2");
      await tap("edit-view-Cancel");
      await say("a11-cancelled");
      const [x, y, w, h] = await box("send-card-main");
      const at = `${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`;
      shell(`input tap ${at}`);
      await say("a12-sending");
      await sleep(3000);
      await say("a13-sent");
    });

    await askSend([{ text: LONG, files: [PDF, NOTES, SHEET] }]);
    await waitFor("send-card");
    await film("b-long-text", async () => {
      await say("b1-open");
      await openText();
      await say("b2-edit");
      await type("Typed ");
      await say("b3-typed");
      await drag("edit-view-input", 100);
      await say("b4-scrolled");
      await drag("edit-view-input", -100);
      await tap("edit-view-Done");
      await say("b5-done");
      await tap("send-card-main");
      await sleep(3000);
      await say("b6-sent");
    });

    const asked = await askSend(
      [
        { text: "Hi Mai, the {month} report is ready. The total is {total}.", files: [PDF] },
        { text: "See you Friday!" },
      ],
      { chat_name: "Mai", job: { sentence: null, wait: null } },
    ).catch((error) => console.log("blanks:", String(error).slice(0, 300)));
    if (!asked) await askSend([{ text: "Hi Mai, the report is ready.", files: [PDF] }, { text: "See you Friday!" }], { chat_name: "Mai" });
    await waitFor("send-card");
    await film("c-two-and-blanks", async () => {
      await say("c1-open");
      await tap("send-card-edit", 0);
      await say("c2-edit-first");
      await tap("edit-view-Done");
      await tap("send-card-edit", 1);
      await type(" Typed.");
      await say("c3-edit-second");
      await tap("edit-view-Remove");
      await say("c4-removed");
    });
    await tap("send-card-fold");

    await askSend(oneFile, { chat_name: "Bill Turner" });
    await sleep(2500);
    if (!(await has("send-card"))) await tap("send-card-line");
    await waitFor("send-card");
    await film("d-message-box-first", async () => {
      await tap("message-input-root");
      await type("MyDraft");
      await say("d1-message-box");
      await tap("send-card-edit", 0, 40);
      await say("d2-now-the-card");
      await type(" Typed.");
      await say("d3-typed");
      await tap("edit-view-Done");
      await say("d4-done");
      console.log(variant, "the message box still holds:", JSON.stringify(await inBoxes()));
      await tap("message-input-root");
      await type(" goes on");
      await say("d5-message-box-again");
    });

    await ask("go", { serverId, workspaceId: chats.Questions });
    await sleep(5000);
    await film("e-question", async () => {
      await tap("open-questions-pill");
      await say("e1-question");
      await tap("open-question-Q901-text");
      await type("Green please");
      await say("e2-question-typed");
      console.log(variant, "in the boxes:", JSON.stringify(await inBoxes()));
      await back();
      await say("e3-question-closed");
      shell(`input tap ${180 * DP} ${60 * DP}`);
      await sleep(1500);
    });
    await film("f-run-card", async () => {
      await tap("code-block-run");
      await sleep(1500);
      await say("f1-run");
      await tap("code-run-command");
      await type(" -h");
      await say("f2-run-typed");
      await back();
      await say("f3-run-closed");
    });

    const poster = variant === "new" ? "Posts new" : "Posts";
    const askPost = (name, words, ...more) => {
      writeFileSync(`/tmp/${name}.txt`, words);
      const args = ["/tmp/lab/agent-home-post", "ask", "--site", "xda", "--page", "https://xdaforums.com/t/throwback32.4799999/", "--where", "Throwback32 thread", "--text-file", `/tmp/${name}.txt`, ...more];
      const env = { ...process.env, PASEO_AGENT_ID: agents[poster], POST_CARD_PORT: "47931" };
      console.log(execFileSync("python3", args, { encoding: "utf8", env }).trim().slice(0, 200));
    };
    writeFileSync("/tmp/their.txt", "Does it run on the Note 8 too?");
    askPost(`post-${variant}`, `Yes, it runs on the Note 8. I tested it there last week (${variant}).`, "--to", "yaros1av", "--their-words", "/tmp/their.txt");
    await ask("go", { serverId, workspaceId: chats[poster] });
    await waitFor("post-card");
    await sleep(3000);
    await film("h-post-card", async () => {
      await say("h1-open");
      await tap("post-card-edit");
      await say("h2-edit");
      await type(" Typed.");
      await tap("edit-view-Done");
      await say("h3-done");
      await tap("send-card-extra");
      await say("h4-wish");
      await type("Say it shorter");
      await say("h5-wish-typed");
      await tap("edit-view-Cancel");
      await say("h6-wish-cancelled");
      await tap("send-card-main");
      await sleep(1500);
      await say("h7-posted");
    });

    await ask("setting", { uiBaseFontSize: 18 });
    await launch();
    await ask("go", { serverId, workspaceId: chats[manager] });
    await sleep(5000);
    if (!(await has("send-card"))) await tap("send-card-line");
    await waitFor("send-card");
    await film("g-text-18", async () => {
      await say("g1-open");
      await openText();
      await say("g2-edit");
      await type(" Typed.");
      await back();
      await say("g3-closed");
    });
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 700));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
