// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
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
// FILMS of the box and its list, by finger.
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
  "^(archive-handover-.*|save-before-archive-save|sheet-header-back)$";

let failed = false;
for (const variant of variants) {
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
  const VIETNAMESE = Object.keys(chats).find((title) => title.startsWith("Bản dịch"));
  const row = (title) => `archive-handover-chat-${chats[title].id}`;
  const openBox = async (title) => {
    const key = `${serverId}:${chats[title].workspaceId}`;
    // The rows are there while the sidebar is shut too, to the left of the screen.
    const shut = async () => {
      const found = await ask("boxes", { pattern: `^sidebar-workspace-kebab-${key}$` });
      return !(found[0]?.box?.[0] > 0);
    };
    if (await shut()) await press("menu-button");
    await sleep(2500);
    console.log(variant, "sidebar shut:", await shut());
    await press(`sidebar-workspace-kebab-${key}`);
    await sleep(1500);
    await press(`sidebar-workspace-menu-archive-${key}`);
    await waitFor(`archive-handover-takers-${chats[title].id}`);
  };
  const must = (what, ok) => {
    console.log(ok ? "  ok  " : "  RED ", variant, what);
    if (!ok) failed = true;
  };
  const other = `archive-handover-other-${chats["Release manager"].id}`;
  const settings = async (values) => {
    await ask("setting", values);
    await launch();
    await ask("go", { serverId, workspaceId: chats.Manager.workspaceId });
    await sleep(5000);
  };
  const run = async (look) => {
    await film(`${look}-1-pick-by-name`, async () => {
      await openBox("Release manager");
      await say(`${look}-1-box`);
      await tap(other);
      await say(`${look}-2-list`);
      must("no keyboard until you tap the search", !keyboardUp());
      await drag("archive-handover-list", -300);
      await say(`${look}-3-list-scrolled`);
      await drag("archive-handover-list", 400);
      await tap("archive-handover-search");
      await say(`${look}-4-keyboard`);
      await drag(row("Manager"), -150);
      await say(`${look}-5-scrolled-with-keyboard`);
      await type("ban dich");
      await say(`${look}-6-search`);
      must("found without marks", await has(row(VIETNAMESE)));
      // One tap picks it although the keyboard is up.
      await tap(row(VIETNAMESE));
      await say(`${look}-7-picked`);
      must("one tap picked it", await has(`archive-handover-taker-${chats[VIETNAMESE].id}`));
      must("the keyboard is gone", !keyboardUp());
    });
    await film(`${look}-2-pasted-id-and-back`, async () => {
      await tap(other);
      await tap("archive-handover-search");
      await type("ffffffff");
      await sleep(1500);
      await say(`${look}-8-unknown-id`);
      await back();
      await say(`${look}-9-keyboard-closed`);
      shell("input keyevent 4");
      await sleep(1500);
      await say(`${look}-10-phone-back`);
      must("Back returns to the box", await has(other));
      await tap(other);
      await tap("archive-handover-search");
      await type(chats["Windows build"].id);
      await say(`${look}-11-subagent-id`);
      await tap("sheet-header-back");
      await say(`${look}-12-back-button`);
      await tap(other);
      await tap("archive-handover-search");
      await type(chats["File bank"].id.slice(0, 8));
      await say(`${look}-13-short-id`);
      await tap(row("File bank"));
      await say(`${look}-14-picked-file-bank`);
      must("the short id picked it", await has(`archive-handover-taker-${chats["File bank"].id}`));
      await tap(other);
      await tap("archive-handover-search");
      await press("sheet-header-back");
      await sleep(1500);
      must("no keyboard left after the back button", !keyboardUp());
      await press("save-before-archive-cancel");
      await sleep(1500);
    });
  };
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
    await ask("go", { serverId, workspaceId: chats.Manager.workspaceId });
    await sleep(4000);
    await settings({ uiBaseFontSize: 15, contentFontSize: 16, language: "en" });
    await ask("skin", { skin: "off" });
    await run("dark");
    await ask("skin", { skin: "bright" });
    await run("picture");
    await settings({ uiBaseFontSize: 18, contentFontSize: 18 });
    await ask("skin", { skin: "off" });
    await run("text18");
    await film("z-hand-over", async () => {
      await openBox("School manager");
      const find = `archive-handover-other-${chats["School manager"].id}`;
      await say("z1-no-suggestion");
      await tap(find);
      await tap(row("Fork build and install"));
      await say("z2-picked");
      await tap("save-before-archive-save");
      await say("z3-handing-over");
      const calls = readFileSync("/tmp/lab-agent-home/calls", "utf8");
      must("handed over to the picked chat", calls.includes(`handover start ${chats["School manager"].id} --to ${chats["Fork build and install"].id}`));
    });
  } catch (error) {
    failed = true;
    console.log(variant, "FAILED", error.stack?.slice(0, 700));
    picture(`${variant}-failed`);
  }
}
process.exit(failed ? 1 : 0);
