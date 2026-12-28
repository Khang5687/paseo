// Lab: opens the same places in both apps, takes a picture of each, and writes down which named
// parts (testIDs) each app drew, so a part one app lacks shows up by itself.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const files = path.join(os.homedir(), "lab-projects", "gamma");

export async function pictures({ OPEN, seed, out, log, rowId, sleep, connect }) {
  const host = seed.serverId;
  const client = await connect();
  // Something for Changes to show.
  writeFileSync(path.join(files, "src/part-0.ts"), "export const changed = 1;\n");
  writeFileSync(path.join(files, "src/new.ts"), "export const added = 2;\n");
  const terminal = await client
    .createTerminal(files, "Lab terminal", undefined, {
      workspaceId: seed.chats.features.workspaceId,
    })
    .catch((error) => ({ error: error.message }));
  log(`terminal ${JSON.stringify(terminal).slice(0, 200)}`);

  const route = (name, to) => [name, (app) => app.go(to)];
  // A row below the edge of the list cannot be tapped in the GPUI app: its address opens it.
  const chat = (name, key) => [
    name,
    (app) =>
      app
        .tapId(rowId(key))
        .catch(() => app.go(`/h/${host}/workspace/${seed.chats[key].workspaceId}`)),
  ];
  const steps = [
    chat("chat-reply", "features"),
    ["chat-reply-top", (app) => app.scroll("agent-chat-scroll", 2000)],
    ["run-card", (app) => app.tapId("code-block-run")],
    ["run-done", (app) => app.tapId("code-run-confirm")],
    ["questions", (app) => app.tapId("open-questions-pill")],
    ["questions-gone", (app) => app.press("escape")],
    ["slash", (app) => app.type("/")],
    ["slash-gone", (app) => app.press("backspace")],
    ["chat-menu", (app) => app.tapId("workspace-header-menu-trigger")],
    ["chat-menu-gone", (app) => app.press("escape")],
    ["drawer", (app) => app.tapId("terminal-drawer-toggle")],
    ["drawer-new", (app) => app.tapId("terminal-drawer-new")],
    ["drawer-hide", (app) => app.tapId("terminal-drawer-hide")],
    ["files", (app) => app.tapId("workspace-explorer-toggle")],
    ["files-tab", (app) => app.tapId("workspace-tab-files")],
    ["files-docs", (app) => app.tapText("docs")],
    ["file-markdown", (app) => app.tapText("guide.md")],
    ["file-html", (app) => app.tapText("page.html")],
    ["files-src", (app) => app.tapText("src")],
    ["file-code", (app) => app.tapText("part-1.ts")],
    ["changes", (app) => app.tapId("workspace-tab-changes_tree")],
    ["changes-file", (app) => app.tapText("part-0.ts")],
    ["files-gone", (app) => app.tapId("workspace-explorer-toggle")],
    chat("tools-chat", "toolsA"),
    ["back", (app) => app.tapId("visit-history-back")],
    ["forward", (app) => app.tapId("visit-history-forward")],
    ["outline", (app) => app.tapId("chat-outline-tick-", true)],
    ["rail-wide", (app) => app.tapId("sidebar-project-rail-toggle")],
    ["rail-closed", (app) => app.tapId("sidebar-project-rail-toggle")],
    ["by-the-way-menu", (app) => app.tapId("workspace-header-menu-trigger")],
    ["by-the-way", (app) => app.tapText("By the way")],
    ["by-the-way-gone", (app) => app.press("cmd-w")],
    ["find", (app) => app.press("cmd-f")],
    ["find-typed", (app) => app.type("scroll", true)],
    ["find-gone", (app) => app.press("escape")],
    ["palette", (app) => app.press("cmd-k")],
    ["palette-typed", (app) => app.type("Long", true)],
    ["palette-gone", (app) => app.press("escape")],
    route("needs-you", "/needs-you"),
    route("spend", "/spend"),
    route("notes", "/notes"),
    route("sessions", "/sessions"),
    route("schedules", "/schedules"),
    route("saved", "/saved"),
    route("new-chat", "/new"),
    route("plugins", "/plugins"),
    route("plugin-screen", `/h/${host}/plugin/lab-slots/slots`),
    route("plugin-settings", `/plugins/hosts/${host}/lab-slots`),
    ...["general", "appearance", "sidebar", "chat", "shortcuts", "notifications", "about"].map(
      (s) => route(`settings-${s}`, `/settings/${s}`),
    ),
    ...["providers", "voice", "usage", "terminals", "daemon"].map((s) =>
      route(`settings-host-${s}`, `/settings/hosts/${host}/${s}`),
    ),
    route("project-page", `/project?key=${encodeURIComponent(`host:${host}:${files}`)}`),
    route("picture-page", `/h/${host}/plugin/lab-slots/slots`),
    ["picture-chosen", (app) => app.tapText("Use the lab picture")],
    ["picture-box", (app) => app.tapText("Open the box")],
    ["picture-box-gone", (app) => app.press("escape")],
    chat("picture-chat", "longA"),
    ["picture-chat-up", (app) => app.scroll("agent-chat-scroll", 900)],
    chat("picture-reply", "features"),
    route("picture-settings", "/settings/appearance"),
    route("picture-end", "/needs-you"),
    route("board", "/board"),
    route("board-later", "/board"),
  ];

  const seen = {};
  for (const name of ["electron", "gpui"]) {
    seen[name] = {};
    let app;
    const start = async () => {
      app = await OPEN[name]();
      await sleep(10_000);
      // The question about the lab plugin; it covers everything until it is answered.
      await app.tapText("Allow").catch((error) => log(`allow: ${error.message.slice(0, 80)}`));
      await sleep(2000);
    };
    try {
      await start();
    } catch (error) {
      log(`pictures ${name}: ${error.message}`);
      continue;
    }
    for (const [index, [step, act]] of steps.entries()) {
      const entry = { ok: true };
      seen[name][step] = entry;
      try {
        entry.found = await act(app);
      } catch (error) {
        entry.ok = false;
        entry.error = String(error.message).slice(0, 300);
      }
      await sleep(2500);
      if (/ran into a problem/.test(await app.texts().catch(() => ""))) {
        log(`${name} ${step} CRASHED: ${(await app.texts()).slice(0, 700)}`);
        await app.shot(path.join(out, `crash-${step}-${name}.png`)).catch(() => {});
        await app.close();
        await start();
      }
      try {
        const file = `p${String(index).padStart(2, "0")}-${step}-${name}.png`;
        await app.shot(path.join(out, file));
        entry.ids = [...new Set((await app.rects("")).map((r) => r.id))].filter(Boolean).sort();
        entry.text = (await app.texts()).slice(0, 3000);
      } catch (error) {
        entry.shotError = String(error.message).slice(0, 300);
        if (/closed/i.test(entry.shotError)) {
          log(`${name} ended at ${step}; starting it again`);
          await app.close();
          await start();
        }
      }
      log(`${name} ${step} ${entry.ok ? "ok" : entry.error} ids ${entry.ids?.length ?? "-"}`);
    }
    if (app.logs)
      writeFileSync(
        path.join(out, `${name}-logs.json`),
        JSON.stringify(await app.logs().catch(String)),
      );
    await app.close();
    execFileSync("sleep", ["2"]);
    writeFileSync(path.join(out, "seen.json"), JSON.stringify(seen, null, 1));
  }
  await client.close();
}
