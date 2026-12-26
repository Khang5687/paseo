// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
const { serverId, chats, dir, files, offer } = JSON.parse(readFileSync("/tmp/world.json", "utf8"));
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
    setTimeout(() => answers.delete(id) && reject(new Error(`${name}: no answer`)), 200_000);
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
async function tap(testID, nth) {
  const [x, y, w, h] = await box(testID, nth);
  // In the message box the words are at the top and the buttons below them.
  const down = testID === "message-input-root" ? 24 : h / 2;
  shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + down) * DP)}`);
  await sleep(1500);
}
const nodes = () => {
  shell("uiautomator dump /sdcard/ui.xml > /dev/null 2>&1 || true");
  const xml = shell("cat /sdcard/ui.xml");
  return [...xml.matchAll(/<node [^>]*>/g)].map(([node]) => {
    const at = (name) => node.match(new RegExp(` ${name}="([^"]*)"`))?.[1] ?? "";
    const [x1, y1, x2, y2] = at("bounds").match(/\d+/g).map(Number);
    return { text: at("text"), desc: at("content-desc"), x1, y1, x2, y2 };
  });
};
const tapNode = async (node, side) => {
  const x = side === "left" ? node.x1 + 40 : (node.x1 + node.x2) / 2;
  shell(`input tap ${Math.round(x)} ${Math.round((node.y1 + node.y2) / 2)}`);
  await sleep(1500);
};
const find = (all, wanted) =>
  all.find((n) => wanted.test(n.text) && n.x2 > n.x1) ??
  all.find((n) => wanted.test(n.desc) && n.x2 > n.x1);
async function tapText(wanted, { left = 15, side } = {}) {
  let seen = [];
  for (; left > 0; left -= 1) {
    seen = nodes();
    const node = find(seen, wanted);
    if (node) return tapNode(node, side);
    await sleep(1000);
  }
  const words = seen.map((n) => n.text || n.desc).filter(Boolean);
  throw new Error(`no ${wanted} on the screen: ${JSON.stringify(words).slice(0, 900)}`);
}
/** Android's own folder picker, by finger: `root` is the entry in its drawer, then the folder. */
async function pickFolder(root, folder, name) {
  await sleep(3000);
  picture(`${name}-picker`);
  await tapText(/^Show roots$/);
  picture(`${name}-roots`);
  await tapText(root);
  await sleep(1500);
  for (const step of folder) await tapText(new RegExp(`^${step}$`));
  picture(`${name}-folder`);
  await tapText(/^use this folder$/i);
  await tapText(/^allow$/i);
  await sleep(1500);
}
const sha = (path) => execFileSync("sha256sum", [path], { encoding: "utf8" }).slice(0, 64);
const landed = () =>
  shell("find /sdcard/Download /sdcard/Documents -type f -exec stat -c '%s %n' {} + || true").trim();
const inFront = () => shell("dumpsys activity activities | grep -m1 topResumedActivity");

let failed = false;
const PLACES = {
  storage: [/^(sdk_gphone.*|Android SDK.*|Internal storage|Pixel.*)$/i, ["Download", "Paseo"]],
  downloads: [/^Downloads$/, ["Paseo"]],
};
for (const variant of variants) {
  for (const link of ["direct", "relay"]) {
    try {
      shell(`pm uninstall ${APP} || true`);
      adb("install", "-g", `/tmp/apk/${variant}.apk`);
      shell("wm size 1080x2376");
      shell("wm density 480");
      shell("cmd uimode night yes");
      shell("rm -rf /sdcard/Download/Paseo; mkdir -p /sdcard/Download/Paseo /sdcard/Documents");
      adb("reverse", "tcp:6813", "tcp:6813");
      await launch();
      if (link === "direct") await ask("addHost", { serverId, endpoint: "localhost:6812" });
      else console.log("relay", JSON.stringify(await ask("addRelay", { url: offer })));
      await sleep(6000);

      if (link === "direct") {
        for (const [place, [root, folder]] of Object.entries(PLACES)) {
          try {
            await ask("pick");
            await pickFolder(root, folder, `${variant}-${place}`);
            const { uri, error } = await ask("picked");
            console.log(variant, place, "picked", uri, error);
            if (!uri) throw new Error("no folder came back");
            for (const size of [1024, 606_489, 60 * 1024 * 1024])
              for (const row of await ask("strategies", { uri, size }))
                console.log(variant, place, JSON.stringify(row));
            console.log(`${place} on disk:\n${landed()}`);
          } catch (error) {
            failed = true;
            console.log(place, "FAILED", error.message);
            picture(`${variant}-${place}-failed`);
            shell("am force-stop com.google.android.documentsui");
            await launch();
          }
          shell("rm -rf /sdcard/Download/Paseo/*");
        }
      }

      for (const [name, size] of Object.entries(files)) {
        for (const [place, [root, folder]] of Object.entries(PLACES)) {
          const step = `${variant}-${link}-${place}-${name}`;
          try {
            shell("rm -rf /sdcard/Download/Paseo/*");
            await ask("go", { serverId, workspaceId: chats.Files });
            await sleep(3000);
            await tapText(new RegExp(name.replace(".", "\\.")), { side: "left" });
            await sleep(3000);
            picture(`${step}-1-file`);
            await tapText(/^Download$/);
            // The bytes come first, then the picker.
            for (let left = 60; left > 0 && !inFront().includes("documentsui"); left -= 1)
              await sleep(1000);
            await pickFolder(root, folder, step);
            await sleep(size > 1e7 ? 4000 : 500);
            const all = await ask("texts");
            const note = all.map((text) => text.words).filter((words) => words.includes(name));
            picture(`${step}-2-after`);
            await sleep(3000);
            const onDisk = landed();
            console.log(step, "wanted", size, "note", JSON.stringify(note), "on disk", onDisk || "NOTHING");
            for (const line of onDisk.split("\n").filter(Boolean)) {
              const path = line.replace(/^\d+ /, "");
              const same = shell(`sha256sum '${path}'`).slice(0, 64) === sha(`${dir}/${name}`);
              console.log("  same bytes:", same);
            }
          } catch (error) {
            failed = true;
            console.log(step, "FAILED", error.message);
            picture(`${step}-failed`);
            shell("am force-stop com.google.android.documentsui");
            await launch();
          }
        }
      }
    } catch (error) {
      failed = true;
      console.log(variant, link, "FAILED", error.stack?.slice(0, 900));
      picture(`${variant}-${link}-failed`);
    }
  }
}
process.exit(failed ? 1 : 0);
