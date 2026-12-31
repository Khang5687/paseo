import { chmod, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createHandoverCli, type HandoverCheck, type HandoverStatus } from "./agent-home.js";
import { createHandoverStore, type HandoverRecord, type HandoverStore } from "./handover.js";
import { SaveBeforeArchive } from "./service.js";

interface FakeChat {
  agentId: string;
  title: string;
  /** Its parent chat, wherever that lives. */
  parent: string | null;
  workspaceId: string;
  main?: boolean;
  /** On hold, or paused alone. */
  paused?: boolean;
  role?: string;
  hidden?: boolean;
  archived?: boolean;
  reply?: string;
  /** What `agent-home retire check` prints for it. */
  check?: string;
  /** What `agent-home handover check` finds; null: agent-home has no `handover`. */
  handover?: HandoverCheck | Error | null;
}

const OPEN: HandoverCheck = {
  open: true,
  items: [{ text: "**Q12** which icon?" }, { text: "Subagent Build runs" }],
  suggest: [
    { id: "taker", title: "Paseo manager", why: "same project" },
    { id: "other", title: "Board", why: "shares: build" },
  ],
};
const MANAGER: FakeChat = {
  agentId: "m1",
  title: "Release manager",
  parent: null,
  workspaceId: "ws1",
  main: true,
  handover: OPEN,
};
const BUILD: FakeChat = { agentId: "c1", title: "Build", parent: "m1", workspaceId: "ws1" };
/** The chats `OPEN` suggests. Neither says that it is a main agent. */
const TAKER: FakeChat = {
  agentId: "taker",
  title: "Paseo manager",
  parent: null,
  workspaceId: "ws-taker",
};
const OTHER: FakeChat = {
  agentId: "other",
  title: "Board",
  parent: null,
  workspaceId: "ws-other",
};

function memoryStore(
  records: HandoverRecord[] = [],
): HandoverStore & { records: HandoverRecord[] } {
  const store = {
    records: structuredClone(records),
    load: async () => structuredClone(store.records),
    save: async (next: HandoverRecord[]) => {
      store.records = structuredClone(next);
    },
  };
  return store;
}

/**
 * A host whose chats close and move, `TAKER` and `OTHER` among them. `stages` scripts what
 * `handover status` answers per chat; the last one repeats, a test may push more, and `done` first
 * moves the chat's subagents to its taker unless `leaves` them.
 */
function setup(
  initial: FakeChat[],
  options: {
    stages?: Record<string, Array<HandoverStatus | Error>>;
    leaves?: boolean;
    onDone?: (chats: FakeChat[]) => void;
    store?: HandoverStore & { records: HandoverRecord[] };
    archive?: () => Promise<void>;
    handoverTimeoutMs?: number;
  } = {},
) {
  const suggested = [TAKER, OTHER].filter(
    ({ agentId }) => !initial.some((chat) => chat.agentId === agentId),
  );
  let chats = structuredClone([...initial, ...suggested]);
  const store = options.store ?? memoryStore();
  const calls: string[] = [];
  const archivedChats: string[] = [];
  const archivedWorkspaces: string[] = [];
  const takers = new Map<string, string>();
  const archiving = new Set<string>();
  const close = async (ids: string[]) => {
    const closed = chats.filter((chat) => ids.includes(chat.agentId));
    chats = chats.filter((chat) => !ids.includes(chat.agentId));
    archivedChats.push(...closed.map((chat) => chat.agentId));
    for (const chat of closed) await service.chatArchived(chat.workspaceId);
  };
  const service = new SaveBeforeArchive({
    listChats: async (workspaceId) => {
      const here = chats.filter((chat) => chat.workspaceId === workspaceId);
      return here.map((chat) => ({
        agentId: chat.agentId,
        title: chat.title,
        parentId: here.some((other) => other.agentId === chat.parent) ? chat.parent : null,
        main: chat.main === true,
        cwd: "/repo",
      }));
    },
    listSubagents: async (agentId) => chats.filter((chat) => chat.parent === agentId),
    readReply: async (agentId) => chats.find((chat) => chat.agentId === agentId)?.reply ?? null,
    retireCheck: async (agentId) => {
      calls.push(`retire ${agentId}`);
      return chats.find((chat) => chat.agentId === agentId)?.check ?? "sure";
    },
    runReader: async () => "",
    useCheapModel: async () => null,
    sendPrompt: async () => undefined,
    waitForTurnEnd: async () => "idle",
    handover: {
      check: async (agentId) => {
        const found = chats.find((chat) => chat.agentId === agentId)?.handover ?? null;
        if (found instanceof Error) throw found;
        return found;
      },
      start: async (agentId, to) => {
        calls.push(`start ${agentId} ${to}`);
        takers.set(agentId, to);
        return { stage: "writing" };
      },
      status: async (agentId) => {
        const list = options.stages?.[agentId] ?? [{ stage: "done" }];
        const status = list.length > 1 ? list.shift()! : list[0]!;
        if (status instanceof Error) throw status;
        if (status.stage === "done" && !options.leaves) {
          for (const chat of chats) {
            if (chat.parent === agentId) chat.parent = takers.get(agentId) ?? "taker";
          }
          options.onDone?.(chats);
        }
        return status;
      },
      cancel: async (agentId) => {
        calls.push(`cancel ${agentId}`);
      },
    },
    handoverStore: store,
    findChat: async (agentId) => {
      const chat = chats.find((c) => c.agentId === agentId);
      if (!chat) return null;
      return {
        agentId,
        title: chat.title,
        workspaceId: chat.workspaceId,
        parentId: chat.parent,
        role: chat.role ?? (chat.main ? "main" : null),
        onHold: chat.paused === true,
        hidden: chat.hidden === true,
        archived: chat.archived === true,
      };
    },
    endHold: async (agentId) => {
      const chat = chats.find((c) => c.agentId === agentId);
      if (!chat?.paused) return;
      calls.push(`wake ${agentId}`);
      chat.paused = false;
    },
    archiveChat: (agentId) => close([agentId]),
    isArchiving: (workspaceId) => archiving.has(workspaceId),
    archive: async (workspaceId) => {
      await options.archive?.();
      archivedWorkspaces.push(workspaceId);
      archiving.add(workspaceId);
      await close(
        chats.filter((chat) => chat.workspaceId === workspaceId).map((chat) => chat.agentId),
      );
      archiving.delete(workspaceId);
    },
    publish: async () => undefined,
    logger: pino({ level: "silent" }),
    handoverPollMs: 1,
    handoverTimeoutMs: options.handoverTimeoutMs,
  });
  const paused = () => chats.filter((chat) => chat.paused).map((chat) => chat.agentId);
  return { service, store, calls, archivedChats, archivedWorkspaces, archiving, close, paused };
}

const toTaker = [{ agentId: "m1", to: "taker" }];

describe("open work of a main agent", () => {
  test("lists what the handover check found and who could take over", async () => {
    const { service } = setup([MANAGER, BUILD]);
    expect(await service.openWork("ws1")).toEqual([
      {
        agentId: "m1",
        title: "Release manager",
        items: ["Q12 which icon?", "Subagent Build runs"],
        handover: { suggest: OPEN.suggest, error: null },
      },
    ]);
  });

  test("leaves out a suggested chat that is archived in the same press", async () => {
    const { service } = setup([MANAGER, { ...TAKER, workspaceId: "ws2" }]);
    const [chat] = await service.openWork("ws1", ["ws1", "ws2"]);
    expect(chat?.handover?.suggest.map((taker) => taker.id)).toEqual(["other"]);
  });

  test("names agent-home's subagents and timers instead of showing their ids", async () => {
    const items = [
      { kind: "question", text: "paseo Q12: which icon?" },
      { kind: "subagent", text: '0cf5451b-1a2d-46b9-ac99-bb0f9b0a6e22 "Windows build" (idle)' },
      { kind: "timer", text: "9085f489 store review (cron 0 3 1 1 *)" },
      { kind: "left", text: "Me: merge it" },
    ];
    const { service } = setup([{ ...MANAGER, handover: { ...OPEN, items } }]);
    expect((await service.openWork("ws1"))[0]?.items).toEqual([
      "paseo Q12: which icon?",
      'Subagent "Windows build" (idle)',
      "Timer store review (cron 0 3 1 1 *)",
      "Me: merge it",
    ]);
  });

  test("says that the chat is on hold, and leaves out a taker that is", async () => {
    const { service } = setup([
      { ...MANAGER, paused: true },
      { ...TAKER, paused: true },
    ]);
    const [chat] = await service.openWork("ws1");
    expect(chat?.handover?.onHold).toBe(true);
    expect(chat?.handover?.suggest.map((taker) => taker.id)).toEqual(["other"]);
  });

  test.each([
    ["nothing open", { ...OPEN, open: false }],
    ["an agent-home without handover", null],
  ])("with %s it asks like any chat: only for what its reply lists", async (_name, handover) => {
    const { service } = setup([
      { ...MANAGER, handover },
      { ...MANAGER, agentId: "m2", handover, reply: "Left to do:\n- **Me:** merge it" },
    ]);
    expect(await service.openWork("ws1")).toEqual([
      { agentId: "m2", title: "Release manager", items: ["Me: merge it"] },
    ]);
  });

  test("a check that fails still asks who takes over, and says why", async () => {
    const { service } = setup([{ ...MANAGER, handover: new Error("timed out") }]);
    expect(await service.openWork("ws1")).toEqual([
      {
        agentId: "m1",
        title: "Release manager",
        items: [],
        handover: { suggest: [], error: "timed out" },
      },
    ]);
  });
});

describe("handing over before the archive", () => {
  test("archives the workspace once the taker has everything", async () => {
    const { service, store, calls, archivedWorkspaces } = setup([MANAGER], {
      stages: { m1: [{ stage: "writing" }, { stage: "taking" }, { stage: "done" }] },
    });
    await service.start(["ws1"], toTaker);
    expect(service.state("ws1")).toMatchObject({ status: "saving", handover: { done: false } });
    await vi.waitFor(() => expect(archivedWorkspaces).toEqual(["ws1"]));
    // The manager itself is never put through the retire check: its handover saves it.
    expect(calls).toEqual(["start m1 taker"]);
    await vi.waitFor(() => expect(store.records).toEqual([]));
    expect(service.state("ws1")).toBeNull();
  });

  test("a failed handover keeps the workspace and says why", async () => {
    const { service, store, archivedWorkspaces, archivedChats } = setup([MANAGER, BUILD], {
      stages: { m1: [{ stage: "failed", why: "Q12 was not taken" }] },
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")).toMatchObject({
      reason: "Q12 was not taken",
      handover: { done: false },
    });
    expect([archivedWorkspaces, archivedChats]).toEqual([[], []]);
    await vi.waitFor(() => expect(store.records).toEqual([]));
  });

  test("a handover that never ends is canceled and keeps the workspace", async () => {
    const { service, calls, archivedWorkspaces } = setup([MANAGER], {
      stages: { m1: [{ stage: "taking" }] },
      handoverTimeoutMs: 10,
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toContain("did not finish in 0 minutes");
    expect(calls).toContain("cancel m1");
    expect(archivedWorkspaces).toEqual([]);
  });

  test("status reads that fail for a while do not end the handover", async () => {
    const down = new Error("daemon not reachable");
    const { service, archivedWorkspaces } = setup([MANAGER], {
      stages: { m1: [down, down, down, { stage: "done" }] },
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(archivedWorkspaces).toEqual(["ws1"]));
  });

  test("never archives while a subagent still belongs to the old chat, wherever it lives", async () => {
    const { service, archivedWorkspaces, archivedChats } = setup(
      [MANAGER, { ...BUILD, workspaceId: "ws9" }],
      { leaves: true },
    );
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")).toMatchObject({
      reason: "subagents still belong to it: Build",
      handover: { done: false },
    });
    expect([archivedWorkspaces, archivedChats]).toEqual([[], []]);
  });

  test("closes only the old chat while its moved subagents work there, then the workspace", async () => {
    const helper = { ...BUILD, agentId: "g1", title: "Build helper", parent: "c1" };
    const { service, store, archivedChats, archivedWorkspaces, close } = setup([
      MANAGER,
      BUILD,
      helper,
    ]);
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")).toMatchObject({
      reason: "still working here: Build helper, Build",
      handover: { done: true },
    });
    expect(archivedChats).toEqual(["m1"]);
    await close(["g1"]);
    expect(archivedWorkspaces).toEqual([]);
    await close(["c1"]);
    expect(archivedWorkspaces).toEqual(["ws1"]);
    expect(service.state("ws1")).toBeNull();
    expect(store.records).toEqual([]);
  });

  test("a chat started during the handover is not archived with the workspace", async () => {
    const { service, archivedChats, archivedWorkspaces } = setup([MANAGER], {
      onDone: (chats) => {
        chats.push({ agentId: "n1", title: "New idea", parent: null, workspaceId: "ws1" });
      },
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() =>
      expect(service.state("ws1")?.reason).toBe("still working here: New idea"),
    );
    expect(archivedChats).toEqual(["m1"]);
    expect(archivedWorkspaces).toEqual([]);
  });

  test("a dirty folder keeps the row when the last chat closes", async () => {
    const { service, close, archivedWorkspaces } = setup([MANAGER, BUILD], {
      archive: async () => {
        throw new Error("2 uncommitted files");
      },
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.handover?.done).toBe(true));
    await close(["c1"]);
    expect(service.state("ws1")).toMatchObject({
      status: "failed",
      reason: "2 uncommitted files",
      handover: { done: true },
    });
    expect(archivedWorkspaces).toEqual([]);
  });

  test("Archive now on a handed-over workspace starts no second archive", async () => {
    const { service, close, archiving, archivedWorkspaces } = setup([MANAGER, BUILD]);
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.handover?.done).toBe(true));
    archiving.add("ws1");
    await close(["c1"]);
    service.clear("ws1");
    expect(archivedWorkspaces).toEqual([]);
    expect(service.state("ws1")).toBeNull();
  });

  test("the workspace's other chats are saved first, and one that is not stops the handover", async () => {
    const other = { agentId: "o1", title: "Voice", parent: null, workspaceId: "ws1" };
    const saved = setup([MANAGER, other]);
    await saved.service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(saved.archivedWorkspaces).toEqual(["ws1"]));
    expect(saved.calls).toEqual(["retire o1", "start m1 taker"]);

    const unsaved = setup([MANAGER, { ...other, check: "needs-reader: open question" }]);
    await unsaved.service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(unsaved.service.state("ws1")?.status).toBe("failed"));
    expect(unsaved.calls).toEqual(["retire o1"]);
    expect(unsaved.archivedWorkspaces).toEqual([]);
  });

  test("hands several workspaces over one by one, each to its own taker", async () => {
    const second = { ...MANAGER, agentId: "m2", title: "Board", workspaceId: "ws2" };
    const stages: HandoverStatus[] = [{ stage: "taking" }];
    const { service, calls, archivedWorkspaces } = setup([MANAGER, second], {
      stages: { m1: stages },
    });
    await service.start(["ws1", "ws2"], [...toTaker, { agentId: "m2", to: "fresh" }]);
    await vi.waitFor(() => expect(calls).toEqual(["start m1 taker"]));
    // Many polls later the second still waits.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toEqual(["start m1 taker"]);
    stages.push({ stage: "failed", why: "no" });
    await vi.waitFor(() => expect(archivedWorkspaces).toEqual(["ws2"]));
    expect(calls).toEqual(["start m1 taker", "start m2 fresh"]);
    expect(service.state("ws1")?.status).toBe("failed");
  });

  test("refuses a taker that another press still hands over", async () => {
    const { service, calls } = setup([MANAGER, { ...MANAGER, agentId: "m2", workspaceId: "ws2" }], {
      stages: { m2: [{ stage: "taking" }] },
    });
    await service.start(["ws2"], [{ agentId: "m2", to: "other" }]);
    await expect(service.start(["ws1"], [{ agentId: "m1", to: "m2" }])).rejects.toThrow(
      "Release manager is being archived too, so it cannot take over",
    );
    await vi.waitFor(() => expect(calls).toEqual(["start m2 other"]));
  });

  test.each<[string, Partial<FakeChat>, string]>([
    ["is archived", { archived: true }, "Paseo manager is archived"],
    [
      "is a subagent",
      { parent: "other" },
      "Paseo manager is a subagent, so its work belongs to its parent",
    ],
    [
      "is taking over another chat",
      { role: "incoming" },
      "Paseo manager is taking over another chat right now",
    ],
    ["has another role", { role: "helper" }, 'Paseo manager has the role "helper"'],
    ["is hidden from agents", { hidden: true }, "Paseo manager is hidden from agents"],
  ])("refuses a taker that %s before anything starts", async (_name, change, reason) => {
    const { service, calls } = setup([MANAGER, { ...TAKER, ...change }]);
    await expect(service.start(["ws1"], toTaker)).rejects.toThrow(
      `${reason}, so it cannot take over`,
    );
    expect(service.state("ws1")).toBeNull();
    expect(calls).toEqual([]);
  });

  test("neither offers nor takes a chat whose workspace a plain archive is closing", async () => {
    const { service, archiving } = setup([MANAGER]);
    archiving.add("ws-taker");
    const [chat] = await service.openWork("ws1");
    expect(chat?.handover?.suggest.map((taker) => taker.id)).toEqual(["other"]);
    await expect(service.start(["ws1"], toTaker)).rejects.toThrow(
      "Paseo manager is being archived too, so it cannot take over",
    );
  });

  test("refuses an id this host does not know", async () => {
    const { service, calls } = setup([MANAGER]);
    await expect(
      service.start(["ws1"], [{ agentId: "m1", to: "0cf5451b-1a2d-46b9-ac99-bb0f9b0a6e22" }]),
    ).rejects.toThrow("This host has no chat 0cf5451b to take over");
    expect(calls).toEqual([]);
  });

  test("refuses a taker that is archived in the same press", async () => {
    const { service, calls } = setup([MANAGER, { ...TAKER, workspaceId: "ws2" }]);
    await expect(service.start(["ws1", "ws2"], toTaker)).rejects.toThrow(
      "Paseo manager is being archived too, so it cannot take over",
    );
    expect(service.state("ws1")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("a main agent on hold", () => {
  const HELD: FakeChat = { ...MANAGER, paused: true };

  test("wakes right before its own handover starts", async () => {
    const stages: HandoverStatus[] = [{ stage: "taking" }];
    const { service, calls, archivedWorkspaces, paused } = setup(
      [
        { ...MANAGER, agentId: "m0", workspaceId: "ws0" },
        { ...HELD, title: "Voice manager" },
      ],
      { stages: { m0: stages } },
    );
    await service.start(["ws0", "ws1"], [{ agentId: "m0", to: "taker" }, ...toTaker]);
    await vi.waitFor(() => expect(calls).toEqual(["start m0 taker"]));
    expect(paused()).toEqual(["m1"]);
    stages.push({ stage: "done" });
    await vi.waitFor(() => expect(archivedWorkspaces).toEqual(["ws0", "ws1"]));
    expect(calls).toEqual(["start m0 taker", "wake m1", "start m1 taker"]);
  });

  test("a failed handover leaves it open and awake", async () => {
    const { service, archivedChats, archivedWorkspaces, paused } = setup([HELD, BUILD], {
      stages: { m1: [{ stage: "taking" }, { stage: "failed", why: "Q12 was not taken" }] },
    });
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() =>
      expect(service.state("ws1")).toMatchObject({ status: "failed", reason: "Q12 was not taken" }),
    );
    expect(paused()).toEqual([]);
    expect([archivedChats, archivedWorkspaces]).toEqual([[], []]);
  });

  test("stays on hold when the workspace's other chats could not be saved", async () => {
    const { service, calls, paused } = setup([
      HELD,
      { ...MANAGER, agentId: "c2", main: false, check: "garbage" },
    ]);
    await service.start(["ws1"], toTaker);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(calls).not.toContain("start m1 taker");
    expect(paused()).toEqual(["m1"]);
  });

  test("cannot take over while it is on hold", async () => {
    const { service, calls, paused } = setup([
      MANAGER,
      { ...HELD, agentId: "taker", title: "Paseo manager", workspaceId: "ws2" },
    ]);
    await expect(service.start(["ws1"], toTaker)).rejects.toThrow(
      "Paseo manager is on hold, so it cannot take over",
    );
    expect(service.state("ws1")).toBeNull();
    expect([calls, paused()]).toEqual([[], ["taker"]]);
  });
});

describe("a daemon restart in the middle", () => {
  const record = (started: boolean, extra: Partial<HandoverRecord> = {}): HandoverRecord => ({
    workspaceId: "ws1",
    startedAt: "2026-12-24T12:00:00.000Z",
    handovers: [{ agentId: "m1", name: "Release manager", to: "taker", started }],
    saved: [],
    keptReason: null,
    ...extra,
  });

  test("picks a running handover up and archives at done", async () => {
    const { service, calls, archivedWorkspaces } = setup([MANAGER], {
      store: memoryStore([record(true)]),
      stages: { m1: [{ stage: "taking" }, { stage: "done" }] },
    });
    await service.resume();
    expect(service.state("ws1")).toMatchObject({ status: "saving", handover: { done: false } });
    await vi.waitFor(() => expect(archivedWorkspaces).toEqual(["ws1"]));
    expect(calls).toEqual([]);
  });

  // An old `done` of the same chat must not archive it.
  test.each([
    ["not started yet", false, "done"],
    ["unknown to agent-home", true, "none"],
  ])("a handover %s is marked failed", async (_name, started, stage) => {
    const { service, store, archivedWorkspaces } = setup([MANAGER], {
      store: memoryStore([record(started)]),
      stages: { m1: [{ stage }] },
    });
    await service.resume();
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toContain("Paseo restarted before the handover began");
    expect(archivedWorkspaces).toEqual([]);
    await vi.waitFor(() => expect(store.records).toEqual([]));
  });

  test("a handed-over workspace still closes with its last chat", async () => {
    const { service, close, archivedWorkspaces } = setup([{ ...BUILD, parent: "taker" }], {
      store: memoryStore([record(true, { keptReason: "still working here: Build" })]),
    });
    await service.resume();
    expect(service.state("ws1")).toMatchObject({
      status: "failed",
      reason: "still working here: Build",
      handover: { done: true },
    });
    await close(["c1"]);
    expect(archivedWorkspaces).toEqual(["ws1"]);
  });

  test("forgets a workspace archived another way", async () => {
    const { service, store } = setup([], { store: memoryStore([record(true)]) });
    await service.resume();
    expect(service.state("ws1")).toBeNull();
    expect(store.records).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("the agent-home handover commands", () => {
  let dir: string;
  const useFake = async (body: string) => {
    const bin = path.join(dir, "agent-home");
    await writeFile(bin, `#!/bin/sh\necho "$PASEO_HOME $*" >> '${dir}/calls'\n${body}\n`);
    await chmod(bin, 0o755);
    vi.stubEnv("PASEO_AGENT_HOME_BIN", bin);
  };
  const calls = async () => (await readFile(path.join(dir, "calls"), "utf8")).trim().split("\n");

  beforeEach(async () => {
    dir = await createTempDir("paseo-handover-");
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await removeTempDir(dir);
  });

  test("runs the contract's commands and reads their JSON", async () => {
    await useFake(`case "$2" in
check) echo '{"open":true,"area":"builds","items":[{"kind":"question","text":"Q12"}],"suggest":[]}';;
start) echo '{"stage":"writing"}';;
status) echo '{"stage":"failed","why":"no answer","to":"b","taken":1,"of":2}';;
esac`);
    const cli = createHandoverCli("/paseo-home");
    expect(await cli.check("a")).toEqual({
      open: true,
      items: [{ kind: "question", text: "Q12" }],
      suggest: [],
    });
    expect(await cli.start("a", "fresh")).toEqual({ stage: "writing" });
    expect(await cli.status("a")).toEqual({ stage: "failed", why: "no answer" });
    await cli.cancel("a");
    expect(await calls()).toEqual([
      "/paseo-home handover check a --json",
      "/paseo-home handover start a --to fresh --no-archive --json",
      "/paseo-home handover status a --json",
      "/paseo-home handover cancel a",
    ]);
  });

  test("an agent-home without handover checks as null; any other failure is an error", async () => {
    const cli = createHandoverCli("/paseo-home");
    await useFake('echo "agent-home: unknown command: handover" >&2; echo usage >&2; exit 2');
    expect(await cli.check("a")).toBeNull();
    await useFake('echo "no such agent a" >&2; exit 1');
    await expect(cli.check("a")).rejects.toThrow(
      "agent-home handover check failed: no such agent a",
    );
  });

  test("the records outlive the process that wrote them", async () => {
    const file = path.join(dir, "archive-handovers.json");
    expect(await createHandoverStore(file).load()).toEqual([]);
    const records: HandoverRecord[] = [
      {
        workspaceId: "ws1",
        startedAt: "2026-12-24T12:00:00.000Z",
        handovers: [{ agentId: "m1", name: "Release manager", to: "fresh", started: true }],
        saved: ["o1"],
        keptReason: null,
      },
    ];
    await createHandoverStore(file).save(records);
    expect(await createHandoverStore(file).load()).toEqual(records);
  });
});
