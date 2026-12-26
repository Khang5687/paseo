import { describe, expect, it } from "vitest";
import type { Note } from "@/notes/model";
import { createNotificationOpenRouter, parseNotificationOpenTarget } from "./model";
import type { NotificationOpenSource, NotificationTap } from "./source";
import { announcedNews } from "@/timeline/news";

class FakeSource implements NotificationOpenSource {
  listeners = new Set<(tap: NotificationTap) => void>();
  acknowledged: string[] = [];
  launchReads = 0;
  constructor(readonly launch: NotificationTap | null) {}
  subscribe(onTap: (tap: NotificationTap) => void) {
    this.listeners.add(onTap);
    return () => {
      this.listeners.delete(onTap);
    };
  }
  async takeLaunchTap() {
    this.launchReads++;
    return this.launch;
  }
  acknowledge(tap: NotificationTap) {
    this.acknowledged.push(tap.id);
  }
  tap(tap: NotificationTap) {
    for (const listener of this.listeners) listener(tap);
  }
}
const launch: NotificationTap = {
  id: "one",
  data: { serverId: "host", workspaceId: "stale", agentId: "agent" },
};
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("notification open", () => {
  it.each([
    [undefined, null],
    [null, null],
    [[], null],
    [{ agentId: "a" }, null],
    [{ serverId: " " }, null],
    [{ serverId: " h " }, { kind: "host", serverId: "h" }],
    [
      { serverId: "h", agentId: "a" },
      { kind: "agent", serverId: "h", agentId: "a" },
    ],
    [
      { serverId: "h", workspaceId: "stale", agentId: "a" },
      { kind: "agent", serverId: "h", agentId: "a" },
    ],
    [
      { serverId: "h", workspaceId: "w", terminalId: "t", agentId: "a" },
      { kind: "terminal", serverId: "h", workspaceId: "w", terminalId: "t" },
    ],
    [
      { serverId: "h", sentFilePath: " /out/clip.mp4 " },
      { kind: "file", serverId: "h", path: "/out/clip.mp4" },
    ],
    [
      { serverId: "h", noteId: " n ", agentId: "a", workspaceId: "w" },
      {
        kind: "note",
        serverId: "h",
        noteId: "n",
        fallback: { kind: "agent", serverId: "h", agentId: "a" },
      },
    ],
    [
      { serverId: "h", noteId: "n", terminalId: "t", workspaceId: "w", cwd: "/repo" },
      {
        kind: "note",
        serverId: "h",
        noteId: "n",
        fallback: { kind: "terminal", serverId: "h", workspaceId: "w", terminalId: "t" },
      },
    ],
    [
      { serverId: "h", noteId: "n", terminalId: "t" },
      { kind: "note", serverId: "h", noteId: "n", fallback: { kind: "host", serverId: "h" } },
    ],
    [
      { serverId: "h", noteId: " ", agentId: "a" },
      { kind: "agent", serverId: "h", agentId: "a" },
    ],
    [{ kind: "plugin", serverId: "h", pluginId: "p" }, null],
    [{ kind: "plugin", serverId: "h", notificationId: "n" }, null],
    [
      {
        kind: "plugin",
        serverId: "h",
        pluginId: "ci",
        notificationId: "n-1",
        open: { type: "screen", screenId: "report", params: { id: "42" } },
        data: { buildId: 42 },
      },
      {
        kind: "plugin",
        serverId: "h",
        pluginId: "ci",
        notificationId: "n-1",
        open: { type: "screen", screenId: "report", params: { id: "42" } },
        data: { buildId: 42 },
      },
    ],
    [
      {
        kind: "plugin",
        serverId: "h",
        pluginId: "ci",
        notificationId: "n-redacted-agent",
        open: { type: "agent", agentId: "a-1" },
      },
      {
        kind: "plugin",
        serverId: "h",
        pluginId: "ci",
        notificationId: "n-redacted-agent",
        open: { type: "agent", agentId: "a-1" },
      },
    ],
    [
      { kind: "plugin", serverId: "h", pluginId: "ci", notificationId: "n-redacted-bare" },
      { kind: "plugin", serverId: "h", pluginId: "ci", notificationId: "n-redacted-bare" },
    ],
  ])("parses %j", (data, expected) => {
    expect(parseNotificationOpenTarget(data)).toEqual(expected);
  });

  function setup(
    whenReadyToNavigate = () => Promise.resolve(),
    notes: { serverId: string; note: Note }[] = [],
    canOpenNote = true,
  ) {
    const source = new FakeSource(launch);
    const agents: unknown[] = [];
    const routes: string[] = [];
    const terminals: unknown[] = [];
<<<<<<< origin/main
    const openedNotes: { serverId: string; noteId: string }[] = [];
    const sentFiles: { serverId: string; path: string }[] = [];
    const forkUpdates: { serverId: string; buildId: string }[] = [];
    const paused: { serverId: string; agentId: string }[] = [];
=======
    const calledHosts: string[] = [];
>>>>>>> da804849fa536017a19edab438ae37754fec8188
    const router = createNotificationOpenRouter({
      source,
      openAgent: (target) => {
        agents.push(target);
      },
      openTerminal: (target) => {
        terminals.push(target);
      },
      openRoute: (route) => {
        routes.push(route);
      },
      resolveNote: async ({ serverId, noteId }) => {
        if (noteId === "throws") throw new Error("host unreachable");
        return (
          notes.find((entry) => entry.serverId === serverId && entry.note.id === noteId)?.note ??
          null
        );
      },
      openNote: (serverId, note) => {
        if (canOpenNote) openedNotes.push({ serverId, noteId: note.id });
        return canOpenNote;
      },
      openSentFile: async (target) => {
        sentFiles.push(target);
      },
      openForkUpdate: async (target) => {
        forkUpdates.push(target);
      },
      pauseAgent: async (target) => {
        paused.push(target);
      },
      whenReadyToNavigate,
      callHost: (serverId) => {
        calledHosts.push(serverId);
      },
    });
<<<<<<< origin/main
    return {
      source,
      agents,
      routes,
      terminals,
      openedNotes,
      sentFiles,
      forkUpdates,
      paused,
      router,
    };
=======
    return { source, agents, routes, terminals, calledHosts, router };
>>>>>>> da804849fa536017a19edab438ae37754fec8188
  }

  it("the spend warning's Pause it button pauses the chat, then opens it; a plain tap only opens", async () => {
    const { source, agents, paused, router } = setup();
    const stop = router.start();
    await flush();
    source.tap({
      id: "spend-pause",
      data: { serverId: "host", workspaceId: "ws", agentId: "spender", reason: "finished" },
      action: "pause",
    });
    await flush();
    source.tap({
      id: "spend-open",
      data: { serverId: "host", workspaceId: "ws", agentId: "other", reason: "finished" },
      action: "open",
    });
    await flush();
    expect(paused).toEqual([{ serverId: "host", agentId: "spender" }]);
    expect(agents).toEqual([
      { serverId: "host", agentId: "agent" },
      { serverId: "host", agentId: "spender" },
      { serverId: "host", agentId: "other" },
    ]);
    expect(source.acknowledged).toEqual(["one", "spend-pause", "spend-open"]);
    stop();
  });

  it("takes the launch tap once across remounts", async () => {
    const { source, agents, router } = setup();
    router.start()();
    const stop = router.start();
    await flush();
    expect(source.launchReads).toBe(1);
    expect(agents).toEqual([{ serverId: "host", agentId: "agent" }]);
    stop();
  });

  it("ignores listener replay of the launch tap after remount", async () => {
    const { source, agents, router } = setup();
    const stop = router.start();
    await flush();
    stop();
    const stopAgain = router.start();
    source.tap(launch);
    await flush();
    expect(agents).toEqual([{ serverId: "host", agentId: "agent" }]);
    expect(source.acknowledged).toEqual(["one"]);
    stopAgain();
  });

  it("waits for readiness before dispatch and acknowledgement", async () => {
    let ready = () => {};
    const readiness = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const { source, agents, calledHosts, router } = setup(() => readiness);
    const stop = router.start();
    await flush();
    expect(agents).toEqual([]);
    expect(source.acknowledged).toEqual([]);
    // The chat restored at a start can be this one, and it asks the host before the tap opens it.
    expect(announcedNews.has("host", "agent")).toBe(true);
    expect(calledHosts).toEqual(["host"]);
    ready();
    await flush();
    expect(agents).toEqual([{ serverId: "host", agentId: "agent" }]);
    expect(source.acknowledged).toEqual(["one"]);
    stop();
  });

  it("acknowledges each distinct tap including invalid targets", async () => {
    const { source, agents, router } = setup();
    const stop = router.start();
    await flush();
    source.tap({ id: "two", data: { serverId: "host", agentId: "second" } });
    source.tap({ id: "invalid", data: undefined });
    await flush();
    expect(agents).toEqual([
      { serverId: "host", agentId: "agent" },
      { serverId: "host", agentId: "second" },
    ]);
    expect(source.acknowledged).toEqual(["one", "two", "invalid"]);
    stop();
  });

  it("dispatches terminals and hosts through their navigation capabilities", async () => {
    const { source, routes, terminals, router } = setup();
    const stop = router.start();
    source.tap({
      id: "terminal",
      data: { serverId: "host", workspaceId: "ws", terminalId: "term" },
    });
    source.tap({ id: "host", data: { serverId: "host" } });
    await flush();
    expect(routes).toEqual(["/h/host"]);
    expect(terminals).toEqual([
      { kind: "terminal", serverId: "host", workspaceId: "ws", terminalId: "term" },
    ]);
    stop();
  });

  const savedNote: Note = {
    id: "note-1",
    text: "check the build",
    quote: "npm run build",
    anchor: { kind: "agent", agentId: "agent", workspaceId: "ws" },
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };

  it("opens a tapped note at its highlighted spot", async () => {
    const { source, agents, openedNotes, router } = setup(undefined, [
      { serverId: "host", note: savedNote },
    ]);
    const stop = router.start();
    await flush();
    source.tap({
      id: "note",
      data: { serverId: "host", noteId: "note-1", agentId: "agent", workspaceId: "ws" },
    });
    await flush();
    expect(openedNotes).toEqual([{ serverId: "host", noteId: "note-1" }]);
    expect(agents).toEqual([{ serverId: "host", agentId: "agent" }]);
    expect(source.acknowledged).toEqual(["one", "note"]);
    stop();
  });

  it("opens a file another device sent, once the app is ready to navigate", async () => {
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => (ready = resolve));
    const { source, sentFiles, routes, agents, router } = setup(() => gate);
    const stop = router.start();
    source.tap({
      id: "file",
      data: { serverId: "host", sentFilePath: "/home/k/out/clip.mp4", agentId: "ignored" },
    });
    await flush();
    expect(sentFiles).toEqual([]);
    ready();
    await flush();
    expect(sentFiles).toEqual([{ serverId: "host", path: "/home/k/out/clip.mp4" }]);
    expect(routes).toEqual([]);
    expect(agents).not.toContainEqual({ serverId: "host", agentId: "ignored" });
    expect(source.acknowledged).toContain("file");
    stop();
  });

  it("starts the fork update from 'Paseo update ready' instead of opening the host", async () => {
    const { source, forkUpdates, routes, router } = setup();
    const stop = router.start();
    source.tap({ id: "update", data: { serverId: "omen", forkUpdate: "2026-11-30T015750Z" } });
    await flush();
    expect(forkUpdates).toEqual([{ serverId: "omen", buildId: "2026-11-30T015750Z" }]);
    expect(routes).toEqual([]);
    expect(source.acknowledged).toContain("update");
    stop();
  });

  it("falls back to the note's chat or terminal when the note cannot be found or opened", async () => {
    const missing = setup();
    const stopMissing = missing.router.start();
    await flush();
    missing.source.tap({
      id: "gone",
      data: { serverId: "host", noteId: "deleted", workspaceId: "ws", terminalId: "term" },
    });
    missing.source.tap({
      id: "offline",
      data: { serverId: "host", noteId: "throws", agentId: "a2" },
    });
    await flush();
    expect(missing.openedNotes).toEqual([]);
    expect(missing.terminals).toEqual([
      { kind: "terminal", serverId: "host", workspaceId: "ws", terminalId: "term" },
    ]);
    expect(missing.agents).toEqual([
      { serverId: "host", agentId: "agent" },
      { serverId: "host", agentId: "a2" },
    ]);
    expect(missing.source.acknowledged).toEqual(["one", "gone", "offline"]);
    stopMissing();

    const unopenable = setup(undefined, [{ serverId: "host", note: savedNote }], false);
    const stopUnopenable = unopenable.router.start();
    await flush();
    unopenable.source.tap({ id: "note", data: { serverId: "host", noteId: "note-1" } });
    await flush();
    expect(unopenable.routes).toEqual(["/h/host"]);
    stopUnopenable();
  });
});
