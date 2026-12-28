// Lab: what the owner does with keys on his Mac, pressed for real in the app he would get.
import { execFileSync } from "node:child_process";
import path from "node:path";

const PICTURE = path.resolve(import.meta.dirname, "../../packages/app/public/pwa-icon-192.png");

export async function extras({
  APPS,
  places,
  seed,
  log,
  sleep,
  press,
  tell,
  quit,
  windowOf,
  mainPid,
  connect,
}) {
  const client = await connect();
  const { agentId } = seed.chats.writerOpen;
  for (const name of ["electron", "gpui"]) {
    const { app } = APPS[name];
    const at = places[name];
    if (!at) continue;
    const step = async (label, keys, wait = 1500) => {
      press("press", ...keys);
      await sleep(wait);
      await tell("shot", `extra-${name}-${label}.png`);
      log(`  extra ${name} ${label}: app running ${Boolean(mainPid(app))}`);
    };
    try {
      await quit(APPS.electron.app);
      await quit(APPS.gpui.app);
      await tell("act", "open", "-n", "-a", app);
      const win = await windowOf(app);
      await sleep(12_000);
      const click = (rect) =>
        tell("act", "click", win.x + rect.x + rect.w / 2, win.y + rect.y + rect.h / 2);
      await click(at.toolsB);
      await sleep(3000);
      await click(at.composer);
      await sleep(500);
      execFileSync("osascript", [
        "-e",
        `set the clipboard to (read (POSIX file "${PICTURE}") as «class PNGf»)`,
      ]);
      await step("paste-picture", ["cmd-v"], 3000);
      await step("drawer", ["ctrl-`"], 3000);
      press("type", 60, "echo alive");
      await step("drawer-typed", ["enter"]);
      await step("drawer-gone", ["ctrl-`"]);
      await step("find", ["cmd-f"]);
      press("type", 60, "scroll");
      await step("find-typed", ["enter"]);
      await step("find-gone", ["escape"]);
      await step("switcher", ["ctrl-tab"]);
      await step("new-chat", ["cmd-n"]);
      await step("settings", ["cmd-,"]);
      await step("settings-gone", ["escape"]);
      await step("plain-capture", ["cmd-shift-2"], 2500);
      await step("plain-capture-gone", ["escape"]);
      await client.sendAgentMessage(agentId, "Write for a long time");
      await sleep(3000);
      await step("quit-while-writing", ["cmd-q"], 3000);
    } catch (error) {
      log(`extra ${name}: ${error.stack}`);
      await tell("shot", `extra-${name}-failed.png`);
    }
    await client.cancelAgent(agentId).catch(() => {});
  }
  await quit(APPS.electron.app);
  await quit(APPS.gpui.app);
  await client.close();
}
