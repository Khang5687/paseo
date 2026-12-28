import { execFileSync, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createGzip } from "node:zlib";
import { chromium, expect, test, type Page } from "@playwright/test";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { hideDeveloperToasts } from "../../app/e2e/support/developer-ui.mjs";
import { expectChatLoaded } from "../../app/e2e/support/helpers/agent-stream";
import { startE2EWorker, type E2EWorker } from "../../app/e2e/support/helpers/e2e-worker";
import { approveClientPluginsInUi } from "../../app/e2e/support/helpers/plugin-execution-approval";
import { pluginRequirements } from "../../app/e2e/support/helpers/plugin-fixture";
import {
  connectSeedClient,
  seedWorkspace,
  type SeedDaemonClient,
  type SeededWorkspace,
} from "../../app/e2e/support/helpers/seed-client";
import {
  startStaticWebServer,
  type StaticWebServer,
} from "../../app/e2e/support/static-web-server";
import { killProcessTree } from "../../app/e2e/support/helpers/spawn-node";
import { DevTools } from "./support/devtools";
import { measureUse, type WindowUse } from "./support/processor-time";

/*
 * What the desktop app costs in processor time while nobody asks anything of it. How to run it and
 * read its numbers: docs/battery-meter.md.
 *
 * Real Electron, a real daemon, made-up chats. It opens several long chats one after another, so
 * that their workspaces stay mounted, then measures each case in `CASES` for a while. With two
 * builds it measures both on the same machine against the same daemon, in the order A B B A.
 *
 *   PASEO_BATTERY_METER=1            run it
 *   PASEO_BATTERY_BUILDS=<json>      [{ "name", "web", "main" }]: a web export made with
 *                                    PASEO_WEB_PLATFORM=electron, and the desktop's main.js
 *   PASEO_BATTERY_OUT=<dir>          where report.json, report.md and the profiles go
 *   PASEO_BATTERY_SOAK_MINUTES=10    instead of the cases, how the first build's memory grows: this
 *                                    long with one agent writing, then as long switching chats
 *   PASEO_BATTERY_WINDOW_MS=30000    length of each case
 *   PASEO_BATTERY_ROUNDS=3           launches per build
 *   PASEO_BATTERY_PLUGINS=6          plugins, each with a process of its own
 *   PASEO_BATTERY_WORKSPACES=60      workspaces in the sidebar
 *   PASEO_BATTERY_TURNS=10           turns of history in each long chat
 */

const RUN = process.env.PASEO_BATTERY_METER === "1";
const OUT = path.resolve(process.env.PASEO_BATTERY_OUT ?? "battery-meter");
const WINDOW_MS = Number(process.env.PASEO_BATTERY_WINDOW_MS ?? 30_000);
const ROUNDS = Number(process.env.PASEO_BATTERY_ROUNDS ?? 3);
const PLUGINS = Number(process.env.PASEO_BATTERY_PLUGINS ?? 6);
const WORKSPACES = Number(process.env.PASEO_BATTERY_WORKSPACES ?? 60);
const WORKSPACES_PER_PROJECT = 5;
const TURNS = Number(process.env.PASEO_BATTERY_TURNS ?? 10);
const READ_CHATS = 5;
const SWITCHES = 12;
const SOAK_MINUTES = Number(process.env.PASEO_BATTERY_SOAK_MINUTES ?? 0);
const PROFILE_MS = 10_000;
const START_SETTLE_MS = 60_000;
const HISTORY_MODEL = "ten-second-stream";
// 25 tokens a second, about what a working agent writes.
const WRITING_MODEL = "thirty-minute-stream";

interface Build {
  name: string;
  web: string;
  main: string;
}

interface Chat {
  cwd: string;
  workspaceId: string;
  agentId: string;
}

interface Scene {
  client: SeedDaemonClient & Pick<DaemonClient, "setAgentModel">;
  open: Chat;
  read: Chat[];
  writers: Chat[];
  cleanup(): Promise<void>;
}

interface Case {
  name: string;
  hidden: boolean;
  /** Has a terminal print in a tab of the open workspace that is behind the chat's. */
  terminal?: boolean;
  writers: (scene: Scene) => Chat[];
  /** Another app's window over this much of ours, with that app in front. */
  behind?: "half" | "all";
  /** The writers work as his chats do, with tool lines, and write words only now and then. */
  works?: boolean;
}

const HIS = (scene: Scene) => [scene.open, ...scene.writers];
const CASES: Case[] = [
  { name: "front, nothing works", hidden: false, writers: () => [] },
  { name: "front, open chat and 2 others work", hidden: false, works: true, writers: HIS },
  { name: "half covered, nothing works", hidden: false, behind: "half", writers: () => [] },
  { name: "half covered, 2 others work", hidden: false, behind: "half", works: true, writers: (scene) => scene.writers },
  { name: "half covered, open chat works", hidden: false, behind: "half", works: true, writers: (scene) => [scene.open] },
  { name: "half covered, open chat and 2 others work", hidden: false, behind: "half", works: true, writers: HIS },
  { name: "half covered, open chat writes words", hidden: false, behind: "half", writers: (scene) => [scene.open] },
  { name: "all covered, open chat and 2 others work", hidden: false, behind: "all", works: true, writers: HIS },
];

// Thirty lines a second, about what a build or a progress bar prints.
const PRINTING =
  'i=0; while :; do i=$((i+1)); echo "step $i of a build that prints"; sleep 0.033; done';

interface Launch {
  build: string;
  cases: Record<string, WindowUse>;
  /** From the press on a workspace's row to the first frame with its chat at the end. */
  switchMs: number[];
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

async function createPlugin(root: string, id: string): Promise<string> {
  const directory = path.join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id, name: id, requirements: pluginRequirements }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    `export default function contribute() { return () => {}; }\n`,
  );
  await writeFile(
    path.join(directory, "index.client.tsx"),
    `import React from "react";
import { useWorkspaces } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

function Item() {
  const workspaces = useWorkspaces();
  return <SidebarRow icon="Puzzle" label={${JSON.stringify(id)} + " " + workspaces.length} onPress={() => {}} />;
}

export default function contribute(client) {
  client.addSidebarHeaderItem({ id: "main", title: ${JSON.stringify(id)}, Component: Item });
  return () => {};
}
`,
  );
  return directory;
}

async function seedScene(pluginRoot: string): Promise<Scene> {
  const client = (await connectSeedClient()) as Scene["client"];
  const seeded: SeededWorkspace[] = [];
  const createChat = async (cwd: string, workspaceId: string, title: string): Promise<Chat> => {
    const agent = await client.createAgent({
      provider: "mock",
      cwd,
      workspaceId,
      title,
      modeId: "load-test",
      model: HISTORY_MODEL,
    });
    return { cwd, workspaceId, agentId: agent.id };
  };

  await client.patchDaemonConfig({ pluginsEnabled: true });
  for (let index = 0; index < PLUGINS; index += 1) {
    await client.installDirectoryPlugin(await createPlugin(pluginRoot, `meter-${index + 1}`));
  }

  const chats: Chat[] = [];
  while (chats.length < WORKSPACES) {
    const project = await seedWorkspace({
      repoPrefix: "battery-",
      title: `Chat ${chats.length + 1}`,
    });
    seeded.push(project);
    chats.push(
      await createChat(project.repoPath, project.workspaceId, `Agent ${chats.length + 1}`),
    );
    for (let extra = 1; extra < WORKSPACES_PER_PROJECT && chats.length < WORKSPACES; extra += 1) {
      const title = `Chat ${chats.length + 1}`;
      const created = await client.createWorkspace({
        source: { kind: "directory", path: project.repoPath, projectId: project.projectId },
        title,
      });
      if (!created.workspace) throw new Error(created.error ?? `No workspace for ${title}`);
      chats.push(await createChat(project.repoPath, created.workspace.id, title));
    }
  }

  const long = chats.slice(-(READ_CHATS + 3));
  for (let turn = 1; turn <= TURNS; turn += 1) {
    await Promise.all(
      long.map(async ({ agentId }) => {
        await client.sendAgentMessage(agentId, `Turn ${turn} of the made-up history.`);
        await client.waitForFinish(agentId, 120_000);
      }),
    );
  }
  const [open, firstWriter, secondWriter, ...read] = long;
  const writers = [firstWriter, secondWriter];
  for (const { agentId } of [open, ...writers]) await client.setAgentModel(agentId, WRITING_MODEL);

  return {
    client,
    open,
    read,
    writers,
    cleanup: async () => {
      for (const project of seeded) await project.cleanup();
      await client.close().catch(() => undefined);
    },
  };
}

function workspaceKey(chat: Chat): string {
  return `${process.env.E2E_SERVER_ID}:${chat.workspaceId}`;
}

async function openChat(page: Page, chat: Chat): Promise<void> {
  await page.getByTestId(`sidebar-workspace-row-${workspaceKey(chat)}`).click({ timeout: 60_000 });
  const workspace = page.getByTestId(`workspace-deck-entry-${workspaceKey(chat)}`);
  await workspace.getByTestId(`workspace-tab-agent_${chat.agentId}`).first().click();
  await expectChatLoaded(page, chat.agentId);
}

/** Opens a printing terminal in the chat's workspace, then goes back to the chat. */
async function openHiddenTerminal(app: DesktopApp, scene: Scene): Promise<string> {
  const { cwd, workspaceId } = scene.open;
  const { terminal, error } = await scene.client.createTerminal(cwd, "build", undefined, {
    workspaceId,
    command: "/bin/sh",
    args: ["-c", PRINTING],
  });
  if (!terminal) throw new Error(error ?? "No terminal");
  await app.drive(async (page) => {
    const workspace = page.getByTestId(`workspace-deck-entry-${workspaceKey(scene.open)}`);
    await workspace.getByTestId(`workspace-tab-terminal_${terminal.id}`).first().click();
    await expect(workspace.getByTestId("terminal-surface").first()).toBeVisible();
    // Its text is on a canvas. Long enough to have drawn some of it.
    await page.waitForTimeout(3_000);
    await openChat(page, scene.open);
  });
  return terminal.id;
}

/** Presses the workspace's row and waits, in the page, until its chat stands at its end. */
async function timeSwitch(page: Page, chat: Chat): Promise<number> {
  const key = workspaceKey(chat);
  await page.evaluate((entryId) => {
    const inFrame = (row: Element, frame: DOMRect) => {
      const box = row.getBoundingClientRect();
      return box.height > 0 && box.bottom > frame.top && box.top < frame.bottom;
    };
    const standsAtEnd = (scroll: HTMLElement) => {
      const frame = scroll.getBoundingClientRect();
      if (frame.height === 0) return false;
      if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight > 2) return false;
      const rows = [...scroll.querySelectorAll("[data-history-row-id]")];
      return rows.some((row) => inFrame(row, frame));
    };
    const { promise, resolve } = Promise.withResolvers<number>();
    let started = 0;
    const look = () => {
      const chats = document.querySelectorAll<HTMLElement>(
        `[data-testid="${entryId}"] [data-testid="agent-chat-scroll"]`,
      );
      // The frame after this one is the first the user can see it in.
      if ([...chats].some(standsAtEnd)) {
        requestAnimationFrame(() => resolve(performance.now() - started));
      } else {
        requestAnimationFrame(look);
      }
    };
    const press = (event: PointerEvent) => {
      started = event.timeStamp;
      requestAnimationFrame(look);
    };
    addEventListener("pointerdown", press, { capture: true, once: true });
    (globalThis as { __batterySwitch?: Promise<number> }).__batterySwitch = promise;
  }, `workspace-deck-entry-${key}`);
  await page.getByTestId(`sidebar-workspace-row-${key}`).click();
  return page.evaluate(
    () => (globalThis as { __batterySwitch?: Promise<number> }).__batterySwitch ?? Promise.reject(),
  );
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (!address || typeof address === "string") throw new Error("No free port");
  return address.port;
}

interface DesktopApp {
  pid: number;
  main: DevTools;
  page: DevTools;
  /** Drives the page with Playwright and lets go of it, so that it is alone while measured. */
  drive<T>(work: (page: Page) => Promise<T>): Promise<T>;
  setHidden(hidden: boolean): Promise<void>;
  bounds(): Promise<{ x: number; y: number; width: number; height: number }>;
  toFront(): Promise<void>;
  close(): Promise<void>;
}

/** Lab only: lays a window over all of ours and says whether the page was told, with nothing attached to the page. */
async function lookCovered(main: DevTools, stage: string): Promise<void> {
  const ask = (code: string) =>
    main.evaluate(
      `(() => { const [win] = process.mainModule.require("electron").BrowserWindow.getAllWindows(); return ${code} })()`,
    );
  const page = (code: string) => ask(`win.webContents.executeJavaScript(${JSON.stringify(code)})`);
  const { x, y, width, height } = (await ask("win.getBounds()")) as {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  await page(
    "globalThis.__log = []; document.addEventListener('visibilitychange', () => globalThis.__log.push([Math.round(performance.now()), document.visibilityState])); true",
  );
  const uncover = await coverWith({ x: x - 20, y: Math.max(0, y - 20), width: width + 40, height: height + 60 });
  await delay(4_000);
  const state = await page(
    "({ visibility: document.visibilityState, focus: document.hasFocus(), log: globalThis.__log })",
  );
  const throttling = await ask("win.webContents.getBackgroundThrottling()");
  const windows = await ask(
    "process.mainModule.require('electron').webContents.getAllWebContents().map((c) => [c.getType(), c.getURL().slice(0, 40), c.isDevToolsOpened()])",
  );
  console.log("STAGE", stage, JSON.stringify({ bounds: { x, y, width, height }, state, throttling, windows }));
  await uncover();
  await delay(2_000);
}

async function coverLab(build: Build, url: string, scene: Scene): Promise<void> {
  const app = await launch(build, url, true);
  try {
    await lookCovered(app.main, "3 page debugger attached");
    await app.drive(async (page) => {
      await hideDeveloperToasts(page);
      await settleStartup(page, scene);
    });
    await lookCovered(app.main, "4 Playwright came and went");
    await app.drive((page) => openChat(page, scene.open));
    await lookCovered(app.main, "5 a chat open");
    await app.drive(async (page) => {
      await page.screenshot({ path: path.join(OUT, "stage.png") });
    });
    await lookCovered(app.main, "6 after a screenshot");
    await app.page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
    await lookCovered(app.main, "7 motion asked for");
    app.page.close();
    await lookCovered(app.main, "8 page debugger gone");
  } finally {
    await app.close();
  }
}

async function launch(build: Build, url: string, looks = false): Promise<DesktopApp> {
  const paseoHome = process.env.E2E_PASEO_HOME;
  if (!paseoHome) throw new Error("E2E_PASEO_HOME is not set");
  const userData = await mkdtemp(path.join(tmpdir(), "battery-user-data-"));
  const pagePort = await freePort();
  const mainPort = await freePort();
  const child = spawn(
    createRequire(__filename)("electron") as unknown as string,
    [
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--inspect=127.0.0.1:${mainPort}`,
      `--remote-debugging-port=${pagePort}`,
      path.resolve(build.main),
    ],
    {
      env: {
        ...process.env,
        PASEO_HOME: paseoHome,
        PASEO_ELECTRON_USER_DATA_DIR: userData,
        PASEO_DISABLE_SINGLE_INSTANCE_LOCK: "1",
        // The extension follows every React commit, which the installed app does not pay for.
        PASEO_REACT_DEVTOOLS: "0",
        EXPO_DEV_URL: url,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const log = createWriteStream(path.join(OUT, `${build.name}.log`), { flags: "a" });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  if (child.pid === undefined) throw new Error("Electron did not start");
  const main = await DevTools.connect(mainPort, () => true);
  if (looks) {
    await delay(20_000);
    await lookCovered(main, "1 just started, his window size");
    await main.evaluate(
      `process.mainModule.require("electron").BrowserWindow.getAllWindows()[0].setContentSize(1440, 900)`,
    );
    await lookCovered(main, "2 made 1440 by 900");
  }
  const page = await DevTools.connect(pagePort, (address) => address.startsWith(url));
  const inWindow = (code: string) =>
    main.evaluate(
      `(() => { const [win] = process.mainModule.require("electron").BrowserWindow.getAllWindows(); ${code} })()`,
    );
  await inWindow("win.setContentSize(1440, 900);");
  return {
    pid: child.pid,
    main,
    page,
    async drive(work) {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${pagePort}`);
      try {
        const findWindow = () =>
          browser
            .contexts()
            .flatMap((context) => context.pages())
            .find((candidate) => candidate.url().startsWith(url));
        // Playwright can report a page a moment after it connected.
        await expect.poll(findWindow, { timeout: 30_000 }).toBeDefined();
        return await work(findWindow()!);
      } finally {
        await browser.close();
      }
    },
    async setHidden(hidden) {
      await inWindow(hidden ? "win.hide();" : "win.show();");
      await expect
        .poll(() => page.evaluate("document.visibilityState"))
        .toBe(hidden ? "hidden" : "visible");
    },
    bounds: () => inWindow("return win.getBounds();"),
    async toFront() {
      await inWindow('process.mainModule.require("electron").app.focus({ steal: true }); win.focus();');
    },
    async close() {
      page.close();
      main.close();
      await killProcessTree(child);
      log.end();
      await rm(userData, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** A second app with one plain window over the given place, in front of ours. */
async function coverWith(bounds: { x: number; y: number; width: number; height: number }) {
  const directory = await mkdtemp(path.join(tmpdir(), "cover-"));
  await writeFile(path.join(directory, "package.json"), '{"name":"cover","main":"main.js"}');
  await writeFile(
    path.join(directory, "main.js"),
    `const { app, BrowserWindow } = require("electron");
app.whenReady().then(() => {
  const win = new BrowserWindow({ ...${JSON.stringify(bounds)}, frame: false, enableLargerThanScreen: true, backgroundColor: "#335577" });
  win.setBounds(${JSON.stringify(bounds)});
  win.loadURL("data:text/html,<body style='background:%23335577'>another app");
  app.focus({ steal: true });
  win.focus();
  setTimeout(() => console.log("COVER", JSON.stringify(win.getBounds()), "focused", win.isFocused()), 2000);
});`,
  );
  const child = spawn(createRequire(__filename)("electron") as unknown as string, [directory], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  await delay(5_000);
  return async () => {
    await killProcessTree(child);
    await rm(directory, { recursive: true, force: true });
  };
}

/** What the page believes, and how often it is drawn. */
const PAGE_STATE = `new Promise((resolve) => {
  let frames = 0;
  const from = performance.now();
  let stop = false;
  const count = () => { frames += 1; if (!stop) requestAnimationFrame(count); };
  requestAnimationFrame(count);
  setTimeout(() => { stop = true; resolve({ visibility: document.visibilityState, focus: document.hasFocus(), frames: Math.round(frames / (performance.now() - from) * 1000) }); }, 2000);
})`;

async function settleStartup(page: Page, scene: Scene): Promise<void> {
  await expect(page.getByTestId(`sidebar-workspace-row-${workspaceKey(scene.open)}`)).toBeVisible({
    timeout: 120_000,
  });
  if (PLUGINS > 0) {
    await approveClientPluginsInUi(
      page,
      Array.from({ length: PLUGINS }, (_, index) => `meter-${index + 1}`),
    );
  }
  // The path on the command line reads as a request to open that folder.
  const connectionPrompt = page.getByTestId("add-host-method-modal");
  if (await connectionPrompt.isVisible()) {
    await connectionPrompt.getByRole("button", { name: "Close", exact: true }).click();
  }
}

/** Where the time went, for reading by hand. It runs after the window, so it costs that nothing. */
async function recordProfile(page: DevTools, name: string): Promise<void> {
  const file = path.join(OUT, name.replaceAll(/[^a-z0-9]+/gi, "-"));
  await page.send("Profiler.enable");
  await page.send("Profiler.start");
  await delay(PROFILE_MS);
  const { profile } = await page.send("Profiler.stop");
  await page.send("Profiler.disable");
  await writeFile(`${file}.cpuprofile`, JSON.stringify(profile));
  // What moves by itself decides how often the window is drawn with nothing else going on.
  const moving = await page.evaluate(`document.getAnimations().map((animation) => ({
    state: animation.playState,
    timing: animation.effect?.getComputedTiming(),
    keyframes: animation.effect?.getKeyframes(),
    element: animation.effect?.target?.closest("[data-testid]")?.dataset.testid,
    shown: animation.effect?.target?.checkVisibility({ visibilityProperty: true }),
  }))`);
  await writeFile(`${file}.animations.json`, JSON.stringify(moving, null, 2));

  const events: unknown[] = [];
  page.on("Tracing.dataCollected", (params) => {
    events.push(...(params as { value: unknown[] }).value);
  });
  const complete = new Promise((resolve) => page.on("Tracing.tracingComplete", resolve));
  await page.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: [
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
        "cc",
      ],
      excludedCategories: ["*"],
    },
  });
  await delay(PROFILE_MS);
  await page.send("Tracing.end");
  await complete;
  await writeFile(`${file}.trace.json`, JSON.stringify({ traceEvents: events }));
}

async function measureBuild(input: {
  build: Build;
  url: string;
  scene: Scene;
  profile: boolean;
}): Promise<Launch> {
  const { build, url, scene, profile } = input;
  const app = await launch(build, url);
  try {
    await app.drive(async (page) => {
      await hideDeveloperToasts(page);
      await settleStartup(page, scene);
      for (const chat of [...scene.read, ...scene.writers, scene.open]) await openChat(page, chat);
      await page.waitForTimeout(5_000);
      await page.screenshot({ path: path.join(OUT, `${build.name}.png`) });
    });
    // GitHub's Macs ask for less motion, and then nothing turns beside a chat that runs.
    await app.page.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });
    // The end of the start would count as the idle window's work.
    await delay(START_SETTLE_MS);

    const cases: Launch["cases"] = {};
    for (const item of CASES) {
      const writers = item.writers(scene);
      const terminalId = item.terminal ? await openHiddenTerminal(app, scene) : null;
      if (item.hidden) await app.setHidden(true);
      let uncover: (() => Promise<void>) | null = null;
      if (item.behind) {
        const { x, y, width, height } = await app.bounds();
        uncover = await coverWith(
          item.behind === "all"
            ? { x: x - 20, y: Math.max(0, y - 20), width: width + 40, height: height + 60 }
            : { x: x + Math.round(width / 2), y, width: Math.round(width / 2), height },
        );
      } else {
        await app.toFront();
      }
      for (const { agentId } of writers)
        await scene.client.sendAgentMessage(
          agentId,
          item.works ? "Work like a real agent." : "Write.",
        );
      // Past the start of the turns, and past the seconds a hidden window takes to go quiet.
      await delay(5_000);
      cases[item.name] = await measureUse({
        electronPid: app.pid,
        main: app.main,
        page: app.page,
        work: () => delay(WINDOW_MS),
      });
      console.log(
        "STATE",
        item.name,
        JSON.stringify(await app.bounds()),
        JSON.stringify(await app.page.evaluate(PAGE_STATE)),
      );
      if (profile) {
        const shot = path.join(OUT, `${item.name.replaceAll(/[^a-z0-9]+/gi, "-")}.png`);
        if (process.platform === "darwin") spawn("screencapture", ["-x", shot]);
      }
      if (profile) await recordProfile(app.page, `${build.name} ${item.name}`);
      for (const { agentId } of writers) await scene.client.cancelAgent(agentId);
      if (terminalId) await scene.client.killTerminal(terminalId);
      if (item.hidden) await app.setHidden(false);
      await uncover?.();
      await delay(3_000);
    }

    const switchMs = await app.drive(async (page) => {
      const times: number[] = [];
      for (let index = 0; index < SWITCHES; index += 1) {
        times.push(await timeSwitch(page, scene.read[index % 2]));
        await page.waitForTimeout(500);
      }
      return times;
    });
    return { build: build.name, cases, switchMs };
  } finally {
    await app.close();
  }
}

interface MemoryReading {
  phase: string;
  minute: number;
  heapMb: number;
  domNodes: number;
  listeners: number;
  /** Memory by kind of process. */
  processesMb: Record<string, number>;
}

/** What is left after a garbage collection; the rest is no growth. */
async function readMemory(app: DesktopApp): Promise<Omit<MemoryReading, "phase" | "minute">> {
  await app.page.send("HeapProfiler.collectGarbage");
  const use = await measureUse({
    electronPid: app.pid,
    main: app.main,
    page: app.page,
    work: () => delay(1_000),
  });
  const { metrics } = await app.page.send<{ metrics: { name: string; value: number }[] }>(
    "Performance.getMetrics",
  );
  return {
    heapMb: use.page.heapMb,
    domNodes: use.page.domNodes,
    listeners: metrics.find(({ name }) => name === "JSEventListeners")?.value ?? 0,
    processesMb: Object.fromEntries(
      Object.entries(use.processes).map(([kind, entry]) => [kind, entry.memoryMb]),
    ),
  };
}

async function saveHeap(page: DevTools, name: string): Promise<void> {
  const file = createGzip();
  const written = pipeline(file, createWriteStream(path.join(OUT, `${name}.heapsnapshot.gz`)));
  page.on("HeapProfiler.addHeapSnapshotChunk", (params) => {
    file.write((params as { chunk: string }).chunk);
  });
  await page.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  file.end();
  await written;
}

async function soak(build: Build, url: string, scene: Scene): Promise<MemoryReading[]> {
  const chats = [...scene.read, ...scene.writers, scene.open];
  const app = await launch(build, url);
  const readings: MemoryReading[] = [];
  const phases = [
    {
      name: "an agent writes in the open chat",
      writers: [scene.open],
      minute: (page: Page) => page.waitForTimeout(60_000),
    },
    {
      name: "going from chat to chat",
      writers: [],
      minute: async (page: Page) => {
        const end = Date.now() + 60_000;
        for (let index = 0; Date.now() < end; index += 1) {
          await openChat(page, chats[index % chats.length]);
          await page.waitForTimeout(1_000);
        }
      },
    },
  ];
  try {
    await app.drive(async (page) => {
      await hideDeveloperToasts(page);
      await settleStartup(page, scene);
      for (const chat of chats) await openChat(page, chat);
    });
    await delay(START_SETTLE_MS);
    await app.page.send("HeapProfiler.enable");
    for (const phase of phases) {
      for (const { agentId } of phase.writers) {
        await scene.client.sendAgentMessage(agentId, "Write.");
      }
      await saveHeap(app.page, `before ${phase.name}`.replaceAll(" ", "-"));
      // One connection for the whole phase: the page keeps what every Playwright connection made.
      await app.drive(async (page) => {
        readings.push({ phase: phase.name, minute: 0, ...(await readMemory(app)) });
        for (let minute = 1; minute <= SOAK_MINUTES; minute += 1) {
          await phase.minute(page);
          readings.push({ phase: phase.name, minute, ...(await readMemory(app)) });
          await writeFile(path.join(OUT, "report.json"), JSON.stringify(readings, null, 2));
        }
      });
      for (const { agentId } of phase.writers) await scene.client.cancelAgent(agentId);
    }
    await saveHeap(app.page, "at-the-end");
    return readings;
  } finally {
    await app.close();
  }
}

function summarizeSoak(readings: MemoryReading[]): string {
  const kinds = ["renderer", "main", "GPU", "daemon"];
  const columns = ["phase", "minute", "heap MB", "DOM nodes", "listeners"];
  const row = (cells: Array<string | number>) => `| ${cells.join(" | ")} |`;
  return `${[
    "Memory after a garbage collection, minute by minute.",
    "",
    row([...columns, ...kinds.map((kind) => `${kind} MB`)]),
    row([...columns, ...kinds].map(() => "---")),
    ...readings.map((reading) =>
      row([
        reading.phase,
        reading.minute,
        reading.heapMb.toFixed(1),
        reading.domNodes,
        reading.listeners,
        ...kinds.map((kind) => (reading.processesMb[kind] ?? 0).toFixed(0)),
      ]),
    ),
  ].join("\n")}\n`;
}

/** WindowServer draws for every app on the Mac, so it stays out of the sum. */
function totalSeconds(processes: WindowUse["processes"]): number {
  return Object.entries(processes)
    .filter(([kind]) => kind !== "WindowServer")
    .reduce((sum, [, { cpuSecondsPerMinute }]) => sum + cpuSecondsPerMinute, 0);
}

/** The same use, as if the machine had been equally fast in every window of the run. */
function atSameSpeed(launches: Launch[]): Launch[] {
  const usual = median(
    launches.flatMap(({ cases }) => Object.values(cases).map(({ gaugeMs }) => gaugeMs)),
  );
  return launches.map((launched) => ({
    ...launched,
    cases: Object.fromEntries(
      Object.entries(launched.cases).map(([name, use]) => {
        const factor = usual / use.gaugeMs;
        const processes = Object.fromEntries(
          Object.entries(use.processes).map(([kind, entry]) => [
            kind,
            { ...entry, cpuSecondsPerMinute: entry.cpuSecondsPerMinute * factor },
          ]),
        );
        const page = { ...use.page, taskMsPerSecond: use.page.taskMsPerSecond * factor };
        return [name, { ...use, processes, page }];
      }),
    ),
  }));
}

function summarize(builds: Build[], measured: Launch[]): string {
  const launches = atSameSpeed(measured);
  const of = (build: string) => launches.filter((item) => item.build === build);
  const row = (cells: Array<string | number>) => `| ${cells.join(" | ")} |`;
  const lines = [
    `Processor seconds per minute (60 = one core fully busy), median of ${ROUNDS} launches, corrected for how fast the machine was.`,
    "",
    row(["case", "build", "all", "main", "renderer", "GPU", "daemon", "plugins", "WindowServer"]),
    row(Array.from({ length: 9 }, () => "---")),
  ];
  for (const { name } of CASES) {
    for (const build of builds) {
      const uses = of(build.name).map((item) => item.cases[name].processes);
      const cpu = (kind: string) =>
        median(uses.map((use) => use[kind]?.cpuSecondsPerMinute ?? 0)).toFixed(2);
      const all = median(uses.map(totalSeconds)).toFixed(2);
      lines.push(
        row([
          name,
          build.name,
          all,
          ...["main", "renderer", "GPU", "daemon", "plugins", "WindowServer"].map(cpu),
        ]),
      );
    }
  }
  lines.push(
    "",
    row([
      "case",
      "build",
      "wakeups/s",
      "memory MB",
      "DOM nodes",
      "heap MB",
      "task ms/s",
      "styles/s",
    ]),
    row(Array.from({ length: 8 }, () => "---")),
  );
  for (const { name } of CASES) {
    for (const build of builds) {
      const uses = of(build.name).map((item) => item.cases[name]);
      const total = (read: (use: WindowUse["processes"][string]) => number) =>
        median(
          uses.map((use) =>
            Object.entries(use.processes)
              .filter(([kind]) => kind !== "WindowServer")
              .reduce((sum, [, entry]) => sum + read(entry), 0),
          ),
        );
      const page = (read: (use: WindowUse["page"]) => number) =>
        median(uses.map((use) => read(use.page)));
      lines.push(
        row([
          name,
          build.name,
          total((use) => use.wakeupsPerSecond ?? 0).toFixed(0),
          total((use) => use.memoryMb).toFixed(0),
          page((use) => use.domNodes).toFixed(0),
          page((use) => use.heapMb).toFixed(0),
          page((use) => use.taskMsPerSecond).toFixed(1),
          page((use) => use.stylesPerSecond).toFixed(1),
        ]),
      );
    }
  }
  lines.push(
    "",
    "All processes in each launch, corrected, and how slow the machine was (1 = usual):",
    "",
    row(["case", ...launches.map(({ build }) => build)]),
    row(["---", ...launches.map(() => "---")]),
  );
  for (const { name } of CASES) {
    const cells = launches.map((launched, index) => {
      const { processes } = measured[index].cases[name];
      const raw = totalSeconds(processes);
      const corrected = totalSeconds(launched.cases[name].processes);
      return `${corrected.toFixed(2)} (${(raw / corrected).toFixed(2)})`;
    });
    lines.push(row([name, ...cells]));
  }
  lines.push(
    "",
    row(["going back to a chat", "median ms", "slowest ms"]),
    row(["---", "---", "---"]),
  );
  for (const build of builds) {
    const times = of(build.name).flatMap((item) => item.switchMs);
    lines.push(row([build.name, median(times).toFixed(0), Math.max(...times).toFixed(0)]));
  }
  return `${lines.join("\n")}\n`;
}

// Playwright's own recording would be part of what is measured.
test.use({ trace: "off", screenshot: "off", video: "off" });

const describe = RUN ? test.describe : test.describe.skip;

describe("Battery meter", () => {
  test("processor time of the desktop app", async () => {
    const builds = JSON.parse(process.env.PASEO_BATTERY_BUILDS ?? "[]") as Build[];
    if (builds.length === 0) throw new Error("PASEO_BATTERY_BUILDS names no build");
    test.setTimeout(3 * 60 * 60_000);
    await mkdir(OUT, { recursive: true });

    const pluginRoot = await mkdtemp(path.join(tmpdir(), "battery-plugins-"));
    const servers: StaticWebServer[] = [];
    let worker: E2EWorker | null = null;
    let scene: Scene | null = null;
    const launches: Launch[] = [];
    try {
      for (const build of builds) servers.push(await startStaticWebServer(path.resolve(build.web)));
      const urls = servers.map((server) => `http://localhost:${server.port}`);
      worker = await startE2EWorker(0, { environment: { PASEO_CORS_ORIGINS: urls.join(",") } });
      scene = await seedScene(pluginRoot);
      if (SOAK_MINUTES > 0) {
        const summary = summarizeSoak(await soak(builds[0], urls[0], scene));
        await writeFile(path.join(OUT, "report.md"), summary);
        console.log(summary);
        return;
      }
      if (process.env.PASEO_BATTERY_COVER === "1") {
        await coverLab(builds[0], urls[0], scene);
        await writeFile(path.join(OUT, "report.md"), "cover");
        return;
      }
      for (let round = 0; round < ROUNDS; round += 1) {
        const order = builds.map((build, index) => ({ build, url: urls[index] }));
        if (round % 2 === 1) order.reverse();
        for (const { build, url } of order) {
          launches.push(await measureBuild({ build, url, scene, profile: round === ROUNDS - 1 }));
          const report = {
            machine: execFileSync("uname", ["-a"], { encoding: "utf8" }).trim(),
            windowMs: WINDOW_MS,
            launches,
          };
          await writeFile(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
        }
      }
      const summary = summarize(builds, launches);
      await writeFile(path.join(OUT, "report.md"), summary);
      console.log(summary);
    } finally {
      await scene?.cleanup();
      await worker?.close();
      for (const server of servers) await server.close();
      await rm(pluginRoot, { recursive: true, force: true });
    }
  });
});
