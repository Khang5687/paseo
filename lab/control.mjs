// Lab only. control.mjs <variant...>: opens each screen at each phone width, takes its picture, writes the boxes.
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer } from "ws";

const variants = process.argv.slice(2);
const APP = "sh.paseo.debug";
const OUT = "/tmp/out";
/** o...: Open with. s...: straight to Downloads. f...: every way to write a file, then downloads. d...: downloads. */
const LAB = process.env.LAB ?? "";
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
async function pickFolder(folder, name) {
  await sleep(3000);
  picture(`${name}-picker`);
  for (const step of folder) {
    await tapText(new RegExp(`^${step}$`));
    await sleep(1500);
  }
  picture(`${name}-folder`);
  await tapText(/^use this folder$/i);
  await tapText(/^allow$/i);
  await sleep(1500);
}
const sha = (path) => execFileSync("sha256sum", [path], { encoding: "utf8" }).slice(0, 64);
const landed = () =>
  shell("find /sdcard/Download /sdcard/Documents -type f -exec stat -c '%s %n' {} + || true").trim();
const inFront = () => shell("dumpsys activity activities | grep -m1 topResumedActivity");

const texts = () => nodes().map((n) => n.text || n.desc).filter(Boolean);
/** Launches a fresh app on one connection. */
async function fresh(variant, link) {
  shell(`pm uninstall ${APP} || true`);
  adb("install", "-g", `/tmp/apk/${variant}.apk`);
  shell("wm size 1080x2376");
  shell("wm density 480");
  shell("cmd uimode night yes");
  shell("rm -rf /sdcard/Download/Paseo; mkdir -p /sdcard/Download/Paseo /sdcard/Documents/Work");
  adb("reverse", "tcp:6813", "tcp:6813");
  await launch();
  if (link === "direct") await ask("addHost", { serverId, endpoint: "localhost:6812" });
  else console.log("relay", JSON.stringify(await ask("addRelay", { url: offer })));
  await sleep(6000);
  await ask("settings", { updates: { offlineFilesAutoSave: false } });
}
const LETTER = "Thư gửi Ken (1).docx";
/** A step starts on a clean screen: no sheet or other app left from the one before. */
async function clean() {
  await launch();
  await ask("skin", { skin: "bright" });
}
/** Taps a file's link in the chat, as the owner does. */
async function openFromChat(name) {
  // With a saved copy, the link opens that one, on a page without Download.
  await ask("forget");
  // The folder picker starts where it was left; start it at the top each time.
  shell("pm clear com.google.android.documentsui");
  await ask("go", { serverId, workspaceId: chats.Files });
  await sleep(3000);
  await tapText(new RegExp(name.replace(/[.()]/g, "\\$&")), { side: "left" });
  await sleep(3500);
}
async function listOfApps(name) {
  await sleep(2500);
  picture(name);
  console.log(name, "in front:", inFront().trim(), "\n  shows", JSON.stringify(texts()).slice(0, 700));
}
/** Why Android says the app went away: a crash, a kill, or this script's own force-stop. */
const exits = () =>
  shell(`dumpsys activity exit-info ${APP} | grep -E 'timestamp=|reason=|description=' | head -24`);
/** Opens one file again and again, to see whether the app ever goes away by itself. */
async function repeat(variant, link) {
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  for (let round = 1; round <= 12; round += 1) {
    await clean();
    await openFromChat("model.xyz");
    const there = inFront().includes(APP);
    console.log(variant, link, "round", round, there ? "in front" : "GONE", inFront().trim());
    if (there) continue;
    failed = true;
    picture(`${variant}-${link}-gone-${round}`);
    console.log(exits());
    console.log(shell("logcat -b crash -d -t 80"));
    console.log(shell("logcat -d -t 1500 | grep -iE 'sh.paseo.debug|ActivityTaskManager|WindowManager' | tail -60"));
  }
}
/** How long after the tap the bar, the note and the file are there. */
async function waits(variant, link) {
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  for (const name of ["one-kb.docx", LETTER, "report.docx"]) {
    await clean();
    await openFromChat(name);
    const before = landed();
    const [x, y, w, h] = await box("file-download");
    const at = Date.now();
    shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
    const seen = {};
    while (Date.now() - at < 15_000) {
      for (const { id } of await ask("boxes", { pattern: "^download-(note|bar)$" })) seen[id] ??= Date.now() - at;
      if (landed() !== before) seen.file ??= Date.now() - at;
      if (seen["download-note"] && seen.file) break;
      await sleep(100);
    }
    const noteAt = Date.now();
    let gone = 0;
    while (seen["download-note"] && !gone && Date.now() - noteAt < 20_000) {
      const left = await ask("boxes", { pattern: "^download-note$" });
      if (left.length === 0) gone = Date.now() - at;
      await sleep(200);
    }
    seen["note gone"] = gone;
    console.log(variant, link, name, "ms after the tap", JSON.stringify(seen));
  }
  console.log(landed());
}
/** A save into a picked folder that is asked about once: the owner leaves Paseo, or Android kills it. */
async function interrupted(variant, link) {
  // kd...: the default folder, which no one picked.
  const straightToDownloads = LAB.startsWith("kd");
  const WORK = straightToDownloads ? "/data/media/0/Download/Paseo" : "/data/media/0/Documents/Work";
  const list = () => shell(`ls -lA ${WORK} | tail -n +2`).trim() || "(empty)";
  await ask("settings", { updates: { downloadAskWhere: false, uiBaseFontSize: 15, contentFontSize: 15 } });
  const button = async () => {
    let found;
    for (let left = 20; left > 0 && !found; left -= 1) {
      found = (await ask("texts")).find((text) => text.words === "Download");
      if (!found) await sleep(1000);
    }
    const [x, y, w, h] = found.box;
    return `input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`;
  };
  const emptied = async (name) => {
    await clean();
    shell(`rm -rf /sdcard/Documents/Work/* ${WORK}/* ${WORK}/.pending*`);
    await openFromChat(name);
  };
  await emptied("one-kb.docx");
  // The first save asks for the folder and keeps it. A build that saves to Downloads is told instead.
  shell(await button());
  await sleep(3000);
  if (inFront().includes("documentsui")) await pickFolder(PLACES.documents, `${variant}-${link}-keep`);
  else if (!straightToDownloads) {
    await clean();
    await ask("route", { path: "/settings/chat" });
    await showFolder();
    await tapText(/^Change$/);
    await pickFolder(PLACES.documents, `${variant}-${link}-keep`);
  }
  await sleep(3000);
  for (const name of ["report.docx", "big.zip"]) {
    try {
      await emptied(name);
      shell(`${await button()}; input keyevent 3`);
      const at = Date.now();
      let last = "";
      const steps = [];
      while (Date.now() - at < (name === "big.zip" ? 150_000 : 25_000)) {
        const now = list().replace(/ +/g, " ");
        if (now !== last) steps.push(`${Date.now() - at} ms: ${now}`);
        last = now;
        await sleep(100);
      }
      const away = !inFront().includes(APP);
      const same = shell(`sha256sum '${WORK}/${name}' || true`).slice(0, 64) === sha(`${dir}/${name}`);
      console.log(`${variant}-${link}-home-${name}`, away ? "Paseo in the background" : "PASEO IN FRONT", same ? "whole" : "NOT WHOLE");
      console.log("  ", [...steps.slice(0, 4), ...steps.slice(4).slice(-3)].join("\n   "));
      shell(`am start -n ${APP}/.MainActivity`);
      await sleep(6000);
      console.log("  opened again:", list().replace(/ +/g, " "));
      picture(`${variant}-${link}-home-${name}`);
    } catch (error) {
      failed = true;
      console.log(variant, link, "home", name, "FAILED", error.message);
    }
  }
  for (const [name, wait] of [["report.docx", 0], ["report.docx", 0], ["report.docx", 0], ["report.docx", 0.01], ["big.zip", 0], ["big.zip", 0], ["big.zip", 0.1], ["big.zip", 0.3]]) {
    try {
      await emptied(name);
      const tapIt = await button();
      // Runs on the phone, as root and past the storage layer, so the kill comes within a millisecond or so.
      const killer = new Promise((resolve) =>
        execFile(
          "adb",
          ["shell", `p=$(pidof ${APP}); i=0; until [ -e '${WORK}/${name}' ] || [ -e '${WORK}/${name}.part' ] || { set -- ${WORK}/.pending-*; [ -e "$1" ]; }; do i=$((i+1)); [ $i -gt 30000000 ] && break; done; ${wait ? `sleep ${wait};` : ""} kill -9 $p; echo killed`],
          { timeout: 90_000 },
          (error, out) => resolve(error ? `no kill: ${error.message.slice(0, 80)}` : out.trim()),
        ),
      );
      await sleep(500);
      shell(tapIt);
      const killed = await killer;
      await sleep(1500);
      const after = list().replace(/ +/g, " ");
      await launch();
      await sleep(3000);
      console.log(`${variant}-${link}-killed-${name} after ${wait} s:`, killed, "| on disk:", after, "| next start:", list().replace(/ +/g, " "));
    } catch (error) {
      failed = true;
      console.log(variant, link, "killed", name, "FAILED", error.message);
      await launch();
    }
  }
}
/** Every place that offers Open with, on the phone the owner has, with a picture behind the app. */
async function opens(variant, link) {
  const at = (step) => `${variant}-${link}-open-${step}`;
  const back = async () => {
    for (let left = 5; left > 0 && !inFront().includes(APP); left -= 1) {
      shell("input keyevent 4");
      await sleep(1500);
    }
  };
  const step = async (name, run) => {
    try {
      await clean();
      await run();
    } catch (error) {
      failed = true;
      console.log(at(name), "FAILED", error.message);
      picture(at(`${name}-failed`));
      console.log(exits());
      console.log(shell("logcat -b crash -d -t 80"));
      await clean();
    }
    await back();
  };
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  await ask("skin", { skin: "bright" });
  await step("letter", async () => {
    await openFromChat(LETTER);
    picture(at("1-page"));
    console.log(at("1-page"), JSON.stringify(texts()));
    await tapText(/^Open with$/);
    await listOfApps(at("2-list"));
    await tapText(/LibreOffice/);
    await sleep(1000);
    await tapText(/^just once$/i, { left: 3 }).catch(() => {});
    await sleep(12_000);
    picture(at("3-libreoffice"));
    console.log(at("3"), "in front:", inFront().trim(), JSON.stringify(texts()).slice(0, 400));
    // Back in Paseo, the same button works again.
    await back();
    picture(at("3b-back"));
    await tapText(/^Open with$/);
    await listOfApps(at("3c-again"));
  });
  await step("share", async () => {
    await openFromChat(LETTER);
    await tapText(/^Share$/);
    await listOfApps(at("4-share"));
  });
  await step("unknown", async () => {
    await openFromChat("model.xyz");
    await tapText(/^Open with$/);
    await listOfApps(at("5-unknown-type"));
  });
  await step("sent", async () => {
    await ask("go", { serverId, workspaceId: chats.Files });
    await sleep(2000);
    await ask("sentFile", { serverId, path: `${dir}/${LETTER}` });
    await sleep(2500);
    picture(at("6-sent-note"));
    await tapText(/^Open with$/, { left: 2 });
    await listOfApps(at("7-sent-list"));
  });
  await step("saved", async () => {
    await ask("route", { path: "/saved" });
    await sleep(3000);
    picture(at("8-saved"));
    await tapText(/Thư gửi Ken/);
    await sleep(2500);
    picture(at("9-saved-file"));
    await tapText(/^Open with$/);
    await listOfApps(at("10-saved-list"));
  });
  await step("downloaded", async () => {
    await openFromChat(LETTER);
    await tapText(/^Download$/);
    for (let left = 4; left > 0 && !inFront().includes("documentsui"); left -= 1) await sleep(1000);
    if (inFront().includes("documentsui")) await pickFolder(PLACES.download, at("download"));
    await sleep(500);
    picture(at("11-download-note"));
    console.log("strip", JSON.stringify(await ask("boxes", { pattern: "^(download-(note|bar)|sheet-tab-header)$" })));
    console.log("on disk", landed());
    await tapText(/^Open with$/, { left: 2 });
    await listOfApps(at("12-download-list"));
    await tapText(/OpenDocument|Document Reader/i);
    await sleep(1000);
    await tapText(/^just once$/i, { left: 3 }).catch(() => {});
    await sleep(10_000);
    picture(at("13-other-reader"));
    console.log(at("13"), "in front:", inFront().trim(), JSON.stringify(texts()).slice(0, 600));
  });
  await step("large text", async () => {
    await ask("settings", { updates: { uiBaseFontSize: 18, contentFontSize: 18 } });
    await openFromChat(LETTER);
    picture(at("18-page"));
    await tapText(/^Open with$/);
    await listOfApps(at("18-list"));
    await back();
    await ask("route", { path: "/saved" });
    await sleep(2500);
    await tapText(/Thư gửi Ken/);
    await sleep(2500);
    picture(at("18-saved-file"));
    await clean();
    await ask("go", { serverId, workspaceId: chats.Files });
    await sleep(2000);
    await ask("sentFile", { serverId, path: `${dir}/${LETTER}` });
    await sleep(2500);
    picture(at("18-sent-note"));
  });
  await ask("skin", { skin: "off" });
}

/** The save settings are the last cards of a long page. */
async function showFolder() {
  await sleep(2500);
  for (let left = 14; left > 0 && !find(nodes(), /^(Change|Choose)$/); left -= 1) {
    shell("input swipe 540 1900 540 700 400");
    await sleep(1200);
  }
}
/** Downloads that ask nothing: Downloads/Paseo, a folder of his own, and that folder gone. */
async function straight(variant, link) {
  const at = (step) => `${variant}-${link}-straight-${step}`;
  const step = async (name, run) => {
    try {
      await clean();
      await run();
    } catch (error) {
      failed = true;
      console.log(at(name), "FAILED", error.message);
      picture(at(`${name}-failed`));
      await clean();
    }
  };
  /** Taps Download on the file's page, waits for the note, and compares what is on disk. */
  const download = async (name) => {
    await openFromChat(name);
    const button = (await ask("texts")).find((text) => text.words === "Download");
    const [x, y, w, h] = button.box;
    shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
    const start = Date.now();
    while (Date.now() - start < 60_000 && (await ask("boxes", { pattern: "^download-note$" })).length === 0)
      await sleep(150);
    const ms = Date.now() - start;
    picture(at(`${name}-note`));
    const all = await ask("texts");
    const note = all.map((text) => text.words).filter((words) => /Saved to|Downloads\/Paseo|not saved|failed|Call to function/i.test(words));
    console.log(at(name), "note after", ms, "ms", JSON.stringify(note), inFront().includes(APP) ? "" : "NOT IN FRONT");
    for (const line of landed().split("\n").filter(Boolean)) {
      const path = line.replace(/^\d+ /, "");
      const same = shell(`sha256sum '${path}'`).slice(0, 64) === sha(`${dir}/${name}`);
      console.log("  ", line, same ? "same bytes as " + name : "other bytes than " + name);
    }
  };
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  await ask("skin", { skin: "bright" });
  for (const name of ["one-kb.docx", "report.docx", "big.zip"]) {
    await step(name, async () => {
      shell("rm -rf /sdcard/Download/Paseo");
      await download(name);
    });
  }
  await step("same name twice", async () => {
    await download(LETTER);
    await clean();
    await download(LETTER);
  });
  await step("deleted, then downloaded again", async () => {
    shell("rm -rf /sdcard/Download/Paseo/one-kb.docx /sdcard/Download/Paseo/report.docx");
    await download("one-kb.docx");
    await clean();
    await download("report.docx");
  });
  await step("open from the note", async () => {
    await download(LETTER);
    await tapText(/^Open with$/, { left: 2 });
    await listOfApps(at("list"));
    await tapText(/LibreOffice/);
    await sleep(12_000);
    picture(at("libreoffice"));
    console.log(at("libreoffice"), "in front:", inFront().trim());
    for (let left = 5; left > 0 && !inFront().includes(APP); left -= 1) {
      shell("input keyevent 4");
      await sleep(1500);
    }
  });
  await step("settings", async () => {
    await ask("route", { path: "/settings/chat" });
    await showFolder();
    picture(at("settings"));
    shell("pm clear com.google.android.documentsui");
    await tapText(/^(Change|Choose)$/);
    shell("mkdir -p /sdcard/Documents/Work");
    await pickFolder(PLACES.documents, at("picker"));
    await sleep(2000);
    picture(at("settings-own-folder"));
    console.log("own folder", JSON.stringify((await ask("texts")).map((text) => text.words)).slice(0, 900));
  });
  await step("own folder", async () => {
    await download("report.docx");
    console.log("work holds", shell("ls -l /sdcard/Documents/Work"));
  });
  await step("large text", async () => {
    await ask("settings", { updates: { uiBaseFontSize: 18, contentFontSize: 18 } });
    await ask("route", { path: "/settings/chat" });
    await showFolder();
    picture(at("18-settings"));
    await download(LETTER);
    await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  });
  await step("own folder gone", async () => {
    shell("rm -rf /sdcard/Documents/Work /sdcard/Download/Paseo");
    await download("one-kb.docx");
    await clean();
    await ask("route", { path: "/settings/chat" });
    await showFolder();
    picture(at("settings-after-gone"));
  });
  await ask("skin", { skin: "off" });
}

/** PDFs inside the app: pages, scroll, zoom, a broken one. */
/** Two fingers through the emulator's touch screen: each frame is the two points, in pixels. */
function fingers(frames, { down = false, up = false } = {}) {
  const device = shell("getevent -pl").split(/add device \d+: /).find((part) => part.includes("virtio_input_multi_touch_1\"")).split("\n")[0].trim();
  const most = Number(shell(`getevent -lp ${device}`).match(/ABS_MT_POSITION_X .*max (\d+)/)[1]);
  const lines = [];
  const send = (type, code, value) => lines.push(`sendevent ${device} ${type} ${code} ${value}`);
  frames.forEach((points, nth) => {
    points.forEach(([x, y], slot) => {
      send(3, 47, slot);
      if (down && nth === 0) send(3, 57, 100 + slot);
      send(3, 53, Math.round((x / 1080) * most));
      send(3, 54, Math.round(((y + 12) / 2400) * most));
      send(3, 58, 512);
    });
    if (down && nth === 0) send(1, 330, 1);
    send(0, 0, 0);
  });
  if (up) {
    for (const slot of [0, 1]) {
      send(3, 47, slot);
      send(3, 57, 4294967295);
    }
    send(1, 330, 0);
    send(0, 0, 0);
  }
  writeFileSync("/tmp/fingers.sh", lines.join("\n"));
  adb("push", "/tmp/fingers.sh", "/data/local/tmp/fingers.sh");
  shell("sh /data/local/tmp/fingers.sh");
}
/** Fingers above each other, `gap` apart around a middle that wanders. */
const pinchPath = (fromGap, toGap, fromY, toY, steps = 25) =>
  Array.from({ length: steps + 1 }, (_, n) => {
    const gap = fromGap + ((toGap - fromGap) * n) / steps;
    const y = fromY + ((toY - fromY) * n) / steps;
    return [[540, y - gap / 2], [540, y + gap / 2]];
  });
async function framesWhileStill() {
  shell(`dumpsys gfxinfo ${APP} reset`);
  await sleep(4000);
  return Number(shell(`dumpsys gfxinfo ${APP}`).match(/Total frames rendered: (\d+)/)[1]);
}
/** Pages too big for 64 MB must come to rest: no new frames while nobody touches the screen. */
async function bigScreens(variant) {
  for (const [name, w, h, density, turn] of [["tall", 3168, 4400, 1200, false], ["side", 1440, 3168, 640, true]]) {
    const at = (step) => `${variant}-big-${name}-${step}`;
    try {
      shell(`wm size ${w}x${h}`);
      shell(`wm density ${density}`);
      await clean();
      await ask("route", { path: "/settings/chat" });
      await sleep(5000);
      console.log(at("settings page"), "frames in 4 s at rest", await framesWhileStill());
      await clean();
      await openFromChat("hundred-pages.pdf");
      await sleep(5000);
      if (turn) {
        shell("settings put system accelerometer_rotation 0; settings put system user_rotation 1");
        await sleep(8000);
      }
      const [wide, high] = turn ? [h, w] : [w, h];
      console.log(at("open"), "frames in 4 s at rest", await framesWhileStill());
      picture(at("open"));
      for (let step = 1; step <= 4; step += 1) {
        shell(`input swipe ${wide / 2} ${Math.round(high * 0.8)} ${wide / 2} ${Math.round(high * 0.5)} 900`);
        await sleep(6000);
        console.log(at(`step ${step}`), "frames in 4 s at rest", await framesWhileStill());
        picture(at(`step-${step}`));
      }
      console.log(shell(`dumpsys meminfo ${APP} | grep -E 'TOTAL PSS|Graphics:|Native Heap:' | head -3`));
    } catch (error) {
      failed = true;
      console.log(at("FAILED"), error.message);
      picture(at("failed"));
    }
    shell("settings put system user_rotation 0");
  }
  shell("wm size 1080x2376");
  shell("wm density 480");
  await sleep(3000);
}
async function pinch(variant) {
  const at = (step) => `${variant}-pinch-${step}`;
  try {
    await clean();
    await openFromChat("hundred-pages.pdf");
    await sleep(2500);
    // A finger that rests a second before it drags.
    shell("input motionevent DOWN 540 1600; sleep 1; for y in 1500 1400 1300 1200 1100 1000; do input motionevent MOVE 540 $y; done; input motionevent UP 540 1000");
    await sleep(1000);
    picture(at("0-held-then-dragged"));
    shell("input swipe 540 1000 540 1800 400");
    await sleep(2500);
    fingers(pinchPath(640, 1500, 1300, 1300), { down: true, up: true });
    await sleep(1500);
    picture(at("1-opened"));
    // The middle wanders 300 down, then the fingers close with it still: the page must not jump.
    fingers(pinchPath(1300, 700, 1200, 1500), { down: true });
    await sleep(800);
    picture(at("2-closing"));
    fingers(pinchPath(700, 120, 1500, 1500));
    await sleep(800);
    picture(at("3-closed"));
    fingers(pinchPath(120, 110, 1500, 1500, 3), { up: true });
    await sleep(1500);
    picture(at("4-lifted"));
  } catch (error) {
    failed = true;
    console.log(at("FAILED"), error.message);
    picture(at("failed"));
  }
}
/** What was not tried yet: two awkward PDFs, folders that are not on the phone, links to a line. */
async function varied(variant) {
  const at = (step) => `${variant}-varied-${step}`;
  const step = async (name, run) => {
    try {
      await clean();
      await run();
    } catch (error) {
      failed = true;
      console.log(at(name), "FAILED", error.message);
      picture(at(`${name}-failed`));
      shell("am force-stop com.google.android.documentsui");
    }
  };
  const words = async () => (await ask("texts")).map((text) => text.words);
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  await ask("skin", { skin: "bright" });
  if (LAB.startsWith("vl")) return await lineLinks();
  if (LAB.startsWith("vf")) return await keptFolder();
  async function keptFolder() {
    const WORK = "/data/data/lab.cloud/files/plus/Work";
    const mode = (name) => shell(`setprop debug.lab.mode "${name}"; getprop debug.lab.mode`);
    const pick = async (name, folder) => {
      await ask("route", { path: "/settings/chat" });
      await showFolder();
      shell("pm clear com.google.android.documentsui");
      await tapText(/^(Change|Choose)$/);
      await pickFolder(folder, at(`${name}-pick`));
      await sleep(2000);
    };
    /** Taps Download and reports the note, where the file is, and what Settings shows after. */
    const download = async (name, file, during = async () => {}) => {
      shell(`rm -rf /sdcard/Download/Paseo ${WORK}/*`);
      await clean();
      await openFromChat(file);
      const [x, y, w, h] = (await ask("texts")).find((text) => text.words === "Download").box;
      shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
      const start = Date.now();
      await during();
      while (Date.now() - start < 60_000 && (await ask("boxes", { pattern: "^download-note$" })).length === 0) await sleep(150);
      const ms = Date.now() - start;
      picture(at(`${name}-note`));
      const note = (await words()).filter((text) => /Saved to|could not|failed/i.test(text));
      console.log(at(name), "note after", ms, "ms", JSON.stringify(note));
      await sleep(2000);
      for (const row of shell(`find ${WORK} /sdcard/Download/Paseo -type f -exec sha256sum {} + || true`).trim().split("\n").filter(Boolean))
        console.log("  ", row.slice(66), row.slice(0, 64) === sha(`${dir}/${file}`) ? "same bytes" : "OTHER BYTES");
      await clean();
      await ask("route", { path: "/settings/chat" });
      await showFolder();
      picture(at(`${name}-settings`));
      const all = await words();
      console.log("   settings:", JSON.stringify(all.slice(all.indexOf("Save folder"), all.indexOf("Save folder") + 5)));
    };
    shell("logcat -c");
    await step("kept-pick", async () => pick("plus", ["Show roots", "Cloud plus", "Work"]));
    // "vft": only the files of one name; "vfn": all but the pictures of the note.
    if (!LAB.startsWith("vft")) {
    await step("kept-ok", () => download("kept-ok", "report.docx"));
    for (const [name, size] of [["offline", 15], ["offline", 18], ["refuse", 15]]) {
      await step(`kept-${name}-${size}`, async () => {
        await ask("settings", { updates: { uiBaseFontSize: size, contentFontSize: size } });
        mode(name);
        await download(`kept-${name}-${size}`, "report.docx");
      });
      mode("");
      await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
    }
    await step("kept-hang", async () => {
      mode("hang");
      await download("kept-hang", "report.docx", async () => {
        // The app has to answer while the folder does not.
        for (let left = 5; left > 0; left -= 1) {
          const asked = Date.now();
          await ask("boxes", { pattern: "^download-note$" });
          console.log("   the app answered in", Date.now() - asked, "ms");
          await sleep(1000);
        }
      });
    });
    mode("");
    await step("kept-back", () => download("kept-back", "report.docx"));
    }
    await step("kept-hang-create", async () => {
      shell(`rm -rf /sdcard/Download/Paseo ${WORK}/*; mkdir -p /sdcard/Documents/Work`);
      const press = async (file) => {
        await openFromChat(file);
        const [x, y, w, h] = (await ask("texts")).find((text) => text.words === "Download").box;
        shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
        await sleep(4000);
      };
      const disk = () => shell(`find ${WORK} /sdcard/Download/Paseo /sdcard/Documents/Work -type f -exec stat -c '%s %n' {} + || true`).trim().replace(/\n/g, " | ");
      mode("hang-create");
      await press("report.docx");
      console.log(at("hang-create"), "first", JSON.stringify((await words()).filter((text) => /Saved to|could not|%|Starting/i.test(text))), disk());
      // The same app goes on: another folder, another file.
      shell("input keyevent 4");
      await sleep(1500);
      await pick("hang-create", PLACES.documents);
      await press("one-kb.docx");
      picture(at("hang-create-second"));
      console.log(at("hang-create"), "second", JSON.stringify((await words()).filter((text) => /Saved to|could not|%|Starting/i.test(text))), disk());
      mode("");
      await sleep(5000);
      console.log(at("hang-create"), "after it answered", disk());
      shell("rm -rf /sdcard/Documents/Work/*");
      console.log(at("twins"), JSON.stringify(await ask("twins", { rounds: 60 })));
      const twins = shell("find /sdcard/Documents/Work -type f -exec sha256sum {} +").trim().split("\n");
      console.log(at("twins"), "120 saved,", twins.length, "files,", new Set(twins.map((row) => row.slice(0, 64))).size, "contents,",
        twins.filter((row) => row.endsWith(".part")).length, "called .part; for example", twins.filter((row) => /twin-7[ .]/.test(row)).map((row) => row.slice(66)).join(" | "));
      await clean();
      await pick("again", ["Show roots", "Cloud plus", "Work"]);
    });
    mode("");
    // The app itself: two downloads of one name wait in the folder and go on at the same moment.
    await step("same-name", async () => {
      shell(`rm -rf /sdcard/Download/Paseo ${WORK}/*`);
      mode("hang-create");
      for (const link of ["report.docx", "the other one"]) {
        await openFromChat(link);
        const [x, y, w, h] = (await ask("texts")).find((text) => text.words === "Download").box;
        shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
        await sleep(4000);
        shell("input keyevent 4");
        await sleep(1500);
      }
      mode("");
      await sleep(8000);
      picture(at("same-name"));
      for (const row of shell(`find ${WORK} /sdcard/Download/Paseo -type f -exec sha256sum {} + || true`).trim().split("\n").filter(Boolean))
        console.log(at("same-name"), row.slice(66), { [sha(`${dir}/report.docx`)]: "the first", [sha(`${dir}/other/report.docx`)]: "the other" }[row.slice(0, 64)] ?? "OTHER BYTES");
    });
    if (LAB.startsWith("vft")) return console.log(shell("logcat -d -s LabCloud:I | cut -c34-").trim());
    for (const size of LAB.startsWith("vfn") ? [] : [15, 18]) {
      for (const language of ["en", "vi", "ru", "fr", "ar"]) {
        await step(`note-${size}-${language}`, async () => {
          await ask("settings", { updates: { uiBaseFontSize: size, contentFontSize: size } });
          await openFromChat("report.docx");
          await ask("settings", { updates: { language } });
          await sleep(1000);
          await ask("folderNote", { fileName: "report.docx", folderProblem: "silent" });
          await sleep(1200);
          picture(at(`note-${size}-${language}`));
        });
        await ask("settings", { updates: { language: "en" } });
      }
    }
    await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
    await step("removed", async () => {
      adb("uninstall", "lab.cloud");
      await download("removed", "report.docx");
    });
    await step("deleted", async () => {
      shell("mkdir -p /sdcard/Documents/Work");
      await pick("deleted", PLACES.documents);
      shell("rm -rf /sdcard/Documents/Work");
      await download("deleted", "report.docx");
    });
    console.log(shell("logcat -d -s LabCloud:I | cut -c34-").trim());
  }
  await step("password", async () => {
    await openFromChat("password.pdf");
    picture(at("password"));
    console.log(at("password"), JSON.stringify((await words()).slice(-14)));
    await tapText(/^Open with$/);
    await listOfApps(at("password-list"));
  });
  await step("bad-pages", async () => {
    await openFromChat("bad-pages.pdf");
    await sleep(2000);
    picture(at("bad-pages-0"));
    for (let swipe = 1; swipe <= 8; swipe += 1) {
      shell("input swipe 540 1900 540 900 700");
      await sleep(1800);
      picture(at(`bad-pages-${swipe}`));
    }
    console.log(at("bad-pages"), JSON.stringify((await words()).slice(-6)), "frames at rest", await framesWhileStill());
  });
  async function line(link, name) {
    await tapText(new RegExp(`^${link}$`), { side: "left" });
    await sleep(5000);
    picture(at(name));
    console.log(at(name), "frames in 4 s at rest", await framesWhileStill());
    const wanted = Number(link.split(":")[1]);
    const numbers = nodes().filter((node) => /^\d+$/.test(node.text) && node.x1 < 60 && node.y2 > node.y1);
    const row = numbers.find((node) => node.text === String(wanted));
    const shown = numbers.map((node) => Number(node.text));
    console.log(at(name), "wanted", wanted, "shows", shown[0], "to", shown.at(-1), "sits at", row?.y1, row ? "OK" : "WRONG");
    if (!shown.includes(wanted)) failed = true;
  };
  for (const [name, root] of [["Cloud", "cloud"], ["Cloud plus", "plus"], ["Full cloud", "full"]]) {
    const folder = `/data/data/lab.cloud/files/${root}/Work`;
    await step(root, async () => {
      shell("logcat -c");
      await ask("route", { path: "/settings/chat" });
      await showFolder();
      shell("pm clear com.google.android.documentsui");
      await tapText(/^(Change|Choose)$/);
      await pickFolder(["Show roots", name, "Work"], at(`${root}-pick`));
      await sleep(2000);
      picture(at(`${root}-settings`));
      for (const file of root === "full" ? ["report.docx"] : ["report.docx", "report.docx", "big.zip", LETTER]) {
        await clean();
        await openFromChat(file);
        const [x, y, w, h] = (await ask("texts")).find((text) => text.words === "Download").box;
        shell(`input tap ${Math.round((x + w / 2) * DP)} ${Math.round((y + h / 2) * DP)}`);
        const start = Date.now();
        while (Date.now() - start < 60_000 && (await ask("boxes", { pattern: "^download-note$" })).length === 0) await sleep(150);
        picture(at(`${root}-${file}-note`));
        console.log(at(root), file, "note after", Date.now() - start, "ms", JSON.stringify((await words()).filter((text) => /Saved to|could not|failed|full/i.test(text))));
        if (file === LETTER) {
          await tapText(/^Open with$/, { left: 2 });
          await listOfApps(at(`${root}-list`));
          await tapText(/LibreOffice/);
          await sleep(12_000);
          picture(at(`${root}-libreoffice`));
          console.log(at(root), "in front:", inFront().trim());
        }
        await sleep(4000);
        for (const row of shell(`find ${folder} -type f -exec sha256sum {} +`).trim().split("\n").filter(Boolean))
          console.log("  ", row.slice(66), row.slice(0, 64) === sha(`${dir}/${file}`) ? `same bytes as ${file}` : `not ${file}`);
      }
      console.log(shell("logcat -d -s LabCloud:I | cut -c34-").trim());
    });
  }
  await lineLinks();
  async function lineLinks() {
    await step("lines", async () => {
    await ask("forget");
    for (const [link, name] of [["long.ts:300", "line-1"], ["long.ts:20", "line-2"], ["long.ts:300", "line-3"], ["agent-lifecycle.md:751", "doc-1"], ["agent-lifecycle.md:400", "doc-2"], ["keyboard-shortcuts.md:139", "doc-3"]]) {
      await launch();
      await ask("go", { serverId, workspaceId: chats.Files });
      await sleep(3000);
      await line(link, name);
    }
    await launch();
    await ask("go", { serverId, workspaceId: chats.Files });
    await sleep(4000);
    execFileSync("bash", ["-c", "pkill -9 -f [p]ackages/server/dist; true"]);
    await sleep(8000);
    picture(at("away"));
    await line("long.ts:300", "line-4-away");
    shell("input swipe 540 1900 540 900 700");
    await sleep(1500);
    picture(at("line-5-dragged"));
    console.log(at("line-5-dragged"), "frames in 4 s at rest", await framesWhileStill());
  });
  }
}
async function pdfs(variant, link) {
  const at = (step) => `${variant}-${link}-pdf-${step}`;
  const place = async () =>
    (await ask("texts")).map((text) => text.words).filter((words) => /^\d+ \/ \d+$/.test(words)).join();
  const middle = "540 1200";
  const doubleTap = () => shell(`input tap ${middle} & sleep 0.08; input tap ${middle}; wait`);
  const swipe = (from, to, ms) => shell(`input swipe ${from} ${to} ${ms}`);
  await ask("settings", { updates: { uiBaseFontSize: 15, contentFontSize: 15 } });
  await ask("skin", { skin: "bright" });
  // The same swipes on a plain page of the app, to know what this emulator can do.
  await clean();
  await ask("route", { path: "/settings/chat" });
  await sleep(3000);
  shell("dumpsys gfxinfo sh.paseo.debug reset");
  for (let left = 6; left > 0; left -= 1) swipe("540 1900", "540 500", 120);
  await sleep(3000);
  console.log("settings page\n" + shell("dumpsys gfxinfo sh.paseo.debug | grep -E 'Total frames|Janky frames:|50th|95th|99th' | head -5"));
  for (const name of ["one-page.pdf", "hundred-pages.pdf", "broken.pdf"]) {
    try {
      await clean();
      await openFromChat(name);
      await sleep(2500);
      picture(at(`${name}-1-open`));
      console.log(at(name), "open", await place());
      if (name === "broken.pdf") {
        console.log(at(name), JSON.stringify((await ask("texts")).map((text) => text.words)).slice(0, 500));
        await tapText(/^Open with$/);
        await listOfApps(at("broken-list"));
        continue;
      }
      doubleTap();
      await sleep(1500);
      picture(at(`${name}-2-zoomed`));
      swipe("800 1200", "300 1200", 300);
      await sleep(1500);
      picture(at(`${name}-3-zoomed-side`));
      doubleTap();
      await sleep(1500);
      picture(at(`${name}-4-back`));
      if (name !== "hundred-pages.pdf") continue;
      shell("dumpsys gfxinfo sh.paseo.debug reset");
      for (let left = 6; left > 0; left -= 1) swipe("540 1900", "540 500", 120);
      await sleep(3000);
      picture(at(`${name}-5-flung`));
      console.log(at(name), "after flings", await place());
      console.log(shell("dumpsys gfxinfo sh.paseo.debug | grep -E 'Total frames|Janky frames:|50th|95th|99th' | head -5"));
      for (let left = link === "direct" ? 170 : 20; left > 0 && (await place()) !== "100 / 100"; left -= 1) swipe("540 2000", "540 300", 60);
      await sleep(2500);
      picture(at(`${name}-6-end`));
      console.log(at(name), "at the end", await place());
      console.log(shell("dumpsys meminfo sh.paseo.debug | grep -E 'TOTAL PSS|Graphics:|Native Heap:' | head -3"));
    } catch (error) {
      failed = true;
      console.log(at(name), "FAILED", error.message);
      picture(at(`${name}-failed`));
      await clean();
    }
  }
  await ask("skin", { skin: "off" });
}

let failed = false;
const PLACES = { download: ["Download", "Paseo"], documents: ["Documents", "Work"] };
for (const variant of variants) {
  for (const link of ["direct", "relay"]) {
    try {
      await fresh(variant, link);
      if (LAB.startsWith("w")) {
        await waits(variant, link);
        continue;
      }
      if (LAB.startsWith("n")) {
        if (link === "relay") continue;
        for (const size of [15, 18]) {
          await ask("settings", { updates: { uiBaseFontSize: size, contentFontSize: size } });
          const notes = {
            en: "The file did not arrive whole, so it was not saved. Try again.",
            fr: "Le fichier n'est pas arrivé en entier, il n'a donc pas été enregistré. Réessayez.",
            full: "This phone is full. Make some space and try again.",
          };
          for (const [which, message] of Object.entries(notes)) {
            await clean();
            await openFromChat("report.docx");
            await ask("failedNote", { fileName: which === "full" ? "report.docx" : "Báo cáo doanh thu quý 4 (bản cuối).docx", message });
            await sleep(1500);
            picture(`note-${size}-${which}`);
          }
        }
        continue;
      }
      if (LAB.startsWith("k")) {
        await interrupted(variant, link);
        continue;
      }
      if (LAB.startsWith("x")) {
        await repeat(variant, link);
        continue;
      }
      if (LAB.startsWith("p")) {
        if (link === "direct") {
          console.log("copy during a save", JSON.stringify(await ask("copyDuringSave").catch((error) => error.message)));
          shell("rm -rf /sdcard/Download/Paseo/*");
          await pinch(variant);
        }
        await pdfs(variant, link);
        // Last: on its side the PDF moves to a tab, which stays open.
        if (link === "direct") await bigScreens(variant);
        continue;
      }
      if (LAB.startsWith("v")) {
        if (link === "direct") await varied(variant);
        continue;
      }
      if (LAB.startsWith("s")) {
        await straight(variant, link);
        continue;
      }
      if (LAB.startsWith("o")) {
        await opens(variant, link);
        continue;
      }
      if (link === "direct" && LAB.startsWith("f")) {
        for (const [place, folder] of Object.entries(PLACES)) {
          try {
            shell("pm clear com.google.android.documentsui");
            await ask("pick");
            await pickFolder(folder, `${variant}-${place}`);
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
          shell("rm -rf /sdcard/Download/Paseo/* /sdcard/Documents/Work/*");
        }
      }

      try {
        // One name twice in a picked folder: the number goes before the extension.
        shell("rm -rf /sdcard/Download/Paseo/* /sdcard/Documents/Work/*");
        for (const round of [1, 2]) {
          await clean();
          await openFromChat(LETTER);
          await tapText(/^Download$/);
          for (let left = 60; left > 0 && !inFront().includes("documentsui"); left -= 1) await sleep(1000);
          await pickFolder(PLACES.documents, `${variant}-${link}-twice-${round}`);
          await sleep(1500);
        }
        console.log("one name twice", link, landed());
      } catch (error) {
        failed = true;
        console.log("one name twice FAILED", error.message);
        await launch();
      }
      for (const [name, size] of Object.entries(files)) {
        for (const [place, folder] of Object.entries(PLACES)) {
          const step = `${variant}-${link}-${place}-${name}`;
          try {
            await clean();
            shell("rm -rf /sdcard/Download/Paseo/* /sdcard/Documents/Work/*");
            await openFromChat(name);
            picture(`${step}-1-file`);
            await tapText(/^Download$/);
            // The bytes come first, then the picker.
            for (let left = 60; left > 0 && !inFront().includes("documentsui"); left -= 1)
              await sleep(1000);
            await pickFolder(folder, step);
            await sleep(size > 1e7 ? 4000 : 500);
            const all = await ask("texts");
            const note = all.map((text) => text.words).filter((words) => words.includes(name) || /Saved to|not whole|failed/i.test(words));
            picture(`${step}-2-after`);
            console.log("  strip", JSON.stringify(await ask("boxes", { pattern: "^(download-(note|bar)|sheet-tab-header)$" })));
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
