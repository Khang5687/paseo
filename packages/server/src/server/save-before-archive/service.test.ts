import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { AGENT_HOME_MISSING } from "./agent-home.js";
import { SaveBeforeArchive, type WorkspaceChat } from "./service.js";

const OPEN_REPLY = "Build is green.\n\nLeft to do:\n- **You:** install the Mac app (C4)\n";
const CLEAN_REPLY = "All merged.\n\nLeft to do: Nothing left.";

interface FakeChat extends WorkspaceChat {
  workspaceId: string;
  reply: string;
  /** What `agent-home retire check` prints for it. */
  check: string;
  provider?: string;
  /** Its answer to the fallback wake; undefined: it never answers. */
  answer?: string;
  /** On hold: a message to it waits until its hold ends. */
  held?: boolean;
}

const chat = (
  agentId: string,
  title: string,
  check: string,
  extra: Partial<FakeChat> = {},
): FakeChat => ({
  agentId,
  title,
  check,
  workspaceId: "ws1",
  parentId: null,
  main: false,
  cwd: "/repo",
  reply: OPEN_REPLY,
  provider: "omp",
  ...extra,
});

function setup(
  chats: FakeChat[],
  options: {
    timeoutMs?: number;
    reader?: (prompt: string) => Promise<string>;
    retireCheck?: (agentId: string) => Promise<string>;
  } = {},
) {
  const replies = new Map(chats.map((c) => [c.agentId, c.reply]));
  const checked: string[] = [];
  const readerPrompts: string[] = [];
  const prompted: string[] = [];
  const models: string[] = [];
  const archived: string[] = [];
  const held = new Set(chats.filter((c) => c.held).map((c) => c.agentId));
  const service = new SaveBeforeArchive({
    listChats: async (workspaceId) => chats.filter((c) => c.workspaceId === workspaceId),
    readReply: async (agentId) => replies.get(agentId) ?? null,
    retireCheck: async (agentId) => {
      checked.push(agentId);
      if (options.retireCheck) return options.retireCheck(agentId);
      return chats.find((c) => c.agentId === agentId)!.check;
    },
    runReader: async ({ prompt }, signal) => {
      readerPrompts.push(prompt);
      if (options.reader) return options.reader(prompt);
      return new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
    useCheapModel: async (agentId) => {
      if (chats.find((c) => c.agentId === agentId)?.provider !== "omp") return null;
      models.push(`${agentId}:cheap`);
      return async () => {
        models.push(`${agentId}:back`);
      };
    },
    sendPrompt: async (agentId, text) => {
      expect(text.startsWith("Chat retire fallback (a job from")).toBe(true);
      if (held.has(agentId)) await new Promise<never>(() => undefined);
      prompted.push(agentId);
    },
    waitForTurnEnd: (agentId, signal) => {
      const answer = chats.find((c) => c.agentId === agentId)?.answer;
      if (answer === undefined) {
        return new Promise<"idle">((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      replies.set(agentId, answer);
      return Promise.resolve("idle");
    },
    // Handovers: handover.test.ts.
    handover: {
      check: async () => null,
      start: async () => ({ stage: "failed" }),
      status: async () => ({ stage: "none" }),
      cancel: async () => undefined,
    },
    handoverStore: { load: async () => [], save: async () => undefined },
    listSubagents: async () => [],
    pausedChat: async () => null,
    endHold: async (agentId) => {
      held.delete(agentId);
    },
    archiveChat: async () => undefined,
    isArchiving: () => false,
    archive: async (workspaceId) => {
      archived.push(workspaceId);
    },
    publish: async () => undefined,
    logger: pino({ level: "silent" }),
    timeoutMs: options.timeoutMs,
  });
  return { service, checked, readerPrompts, prompted, models, archived, held };
}

const block = (agentId: string, sure: string, extra = "") =>
  `RETIRE ${agentId.slice(0, 8)}\nSaved: decisions/paseo.md\nOpen: none\nFiles: clean\n${extra}Sure: ${sure}\n`;

describe("SaveBeforeArchive", () => {
  test("lists only top chats whose reply leaves work open", async () => {
    const { service } = setup([
      chat("a1", "Fork build", "sure"),
      chat("b2", "Sidebar rail", "sure", { reply: CLEAN_REPLY }),
      chat("c3", "Done chat", "sure", { reply: `${OPEN_REPLY}\nRETIRE c3c3c3c3\nSure: yes` }),
      chat("d4", "Its subagent", "sure", { parentId: "b2" }),
    ]);
    expect(await service.openWork("ws1")).toEqual([
      { agentId: "a1", title: "Fork build", items: ["You: install the Mac app (C4)"] },
    ]);
  });

  test("archives at once when every check says sure, waking no chat and starting no reader", async () => {
    const { service, readerPrompts, prompted, archived } = setup([
      chat("a1", "Fork build", "sure"),
      chat("b2", "Sidebar rail", "sure", { reply: CLEAN_REPLY }),
    ]);
    expect(await service.start(["ws1"])).toEqual(["ws1"]);
    expect(service.state("ws1")?.status).toBe("saving");
    await vi.waitFor(() => expect(archived).toEqual(["ws1"]));
    expect(service.state("ws1")).toBeNull();
    expect(readerPrompts).toEqual([]);
    expect(prompted).toEqual([]);
  });

  test("one reader reads every unclear chat of the press and decides each workspace", async () => {
    const a = "aaaaaaaa-0000-0000-0000-000000000001";
    const b = "bbbbbbbb-0000-0000-0000-000000000002";
    const { service, readerPrompts, prompted, archived } = setup(
      [
        chat(a, "Fork build", "needs-reader: newest reply lists open work: You: install"),
        chat(b, "Voice", "needs-reader: 1 of 2 owner answers not found in a decisions file", {
          workspaceId: "ws2",
        }),
      ],
      { reader: async () => `${block(a, "yes")}\n${block(b, "no, Q12 needs the owner")}` },
    );
    await service.start(["ws1", "ws2"]);
    await vi.waitFor(() => expect(service.state("ws2")?.status).toBe("failed"));
    await vi.waitFor(() => expect(archived).toEqual(["ws1"]));
    expect(readerPrompts).toHaveLength(1);
    expect(readerPrompts[0]).toContain(`aaaaaaaa Fork build (full id ${a}): newest reply`);
    expect(readerPrompts[0]).toContain(`bbbbbbbb Voice (full id ${b}): 1 of 2 owner answers`);
    expect(service.state("ws2")?.reason).toBe("Voice says Sure: no, Q12 needs the owner");
    expect(prompted).toEqual([]);
  });

  test("a chat the reader left out, or with a question still open, keeps its workspace", async () => {
    const a = "aaaaaaaa-0000-0000-0000-000000000001";
    const b = "bbbbbbbb-0000-0000-0000-000000000002";
    const { service, archived } = setup(
      [
        chat(a, "Fork build", "needs-reader: open question to the owner: paseo Q4"),
        chat(b, "Voice", "needs-reader: chat is running", { workspaceId: "ws2" }),
      ],
      { reader: async () => block(a, "yes", "Questions: Q4 still open\n") },
    );
    await service.start(["ws1", "ws2"]);
    await vi.waitFor(() => expect(service.state("ws2")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe(
      "Fork build has a question still open: Q4 still open",
    );
    expect(service.state("ws2")?.reason).toBe("Voice the reader gave it no RETIRE block");
    expect(archived).toEqual([]);
  });

  test("a reader that fails keeps the workspace", async () => {
    const { service, archived } = setup(
      [chat("a1", "Fork build", "needs-reader: newest reply lists open work: x")],
      {
        reader: async () => {
          throw new Error("provider omp is not available");
        },
      },
    );
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe(
      "Fork build: the reader stopped: provider omp is not available",
    );
    expect(archived).toEqual([]);
  });

  test("a reader that runs past the limit keeps the workspace", async () => {
    const { service, archived } = setup(
      [chat("a1", "Fork build", "needs-reader: newest reply lists open work: x")],
      { timeoutMs: 20 },
    );
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe("Fork build: the reader did not finish in 0 minutes");
    expect(archived).toEqual([]);
  });

  test("without agent-home nothing is archived and the reason says so", async () => {
    const { service, readerPrompts, prompted, archived } = setup(
      [chat("a1", "Fork build", "sure")],
      {
        retireCheck: async () => {
          throw new Error(AGENT_HOME_MISSING);
        },
      },
    );
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe(AGENT_HOME_MISSING);
    expect(archived).toEqual([]);
    expect(readerPrompts).toEqual([]);
    expect(prompted).toEqual([]);
  });

  test("checks children first and archives a parent whose only reason is its subagents here", async () => {
    const { service, checked, readerPrompts, archived } = setup([
      chat(
        "p1",
        "Paseo manager",
        "needs-reader: 2 open subagents (decide them first): c1 Build, c2 Review",
      ),
      chat("c1", "Build", "sure", { parentId: "p1" }),
      chat("g1", "Build helper", "sure", { parentId: "c1" }),
      chat("c2", "Review", "sure", { parentId: "p1" }),
    ]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(archived).toEqual(["ws1"]));
    expect(checked).toEqual(["g1", "c1", "c2", "p1"]);
    expect(readerPrompts).toEqual([]);
  });

  test("a subagent outside the workspace still sends its parent to the reader", async () => {
    const { service, readerPrompts } = setup(
      [
        chat(
          "p1aaaaaa-0000",
          "Paseo manager",
          "needs-reader: chat is idle; 2 open subagents (decide them first): c1 Build, x9 Elsewhere",
        ),
        chat("c1", "Build", "sure", { parentId: "p1aaaaaa-0000" }),
      ],
      { reader: async () => block("p1aaaaaa-0000", "yes") },
    );
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(readerPrompts).toHaveLength(1));
    expect(readerPrompts[0]).toContain("2 open subagents (decide them first)");
  });

  test("a chat with no transcript gets the fallback wake on the cheap model, then its model back", async () => {
    const a = "aaaaaaaa-0000-0000-0000-000000000001";
    const { service, prompted, models, archived } = setup([
      chat(a, "Kiro chat", "needs-reader: no transcript: provider kiro has no transcript file", {
        answer: block(a, "yes"),
      }),
    ]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(archived).toEqual(["ws1"]));
    expect(prompted).toEqual([a]);
    expect(models).toEqual([`${a}:cheap`, `${a}:back`]);
  });

  test("a held chat with no transcript wakes for its save, and one it cannot save stays on hold", async () => {
    const noTranscript = "needs-reader: no transcript: none";
    const { service, prompted, archived, held } = setup(
      [
        chat("aaaa0001", "Held", noTranscript, { held: true, answer: block("aaaa0001", "yes") }),
        chat("aaaa0002", "Held codex", noTranscript, {
          workspaceId: "ws2",
          held: true,
          provider: "codex",
        }),
        chat("aaaa0003", "Held, sure", "sure", { workspaceId: "ws3", held: true }),
      ],
      { timeoutMs: 1_000 },
    );
    await service.start(["ws1", "ws2", "ws3"]);
    await vi.waitFor(() => expect(service.state("ws2")?.status).toBe("failed"), 3_000);
    await vi.waitFor(() => expect(archived.toSorted()).toEqual(["ws1", "ws3"]));
    expect(prompted).toEqual(["aaaa0001"]);
    expect([...held]).toEqual(["aaaa0002", "aaaa0003"]);
  });

  test("wakes at most 3 chats without a transcript per press, and never one without a cheap model", async () => {
    const noTranscript = "needs-reader: no transcript: none";
    const { service, prompted, archived } = setup([
      chat("aaaa0001", "One", noTranscript, { answer: block("aaaa0001", "yes") }),
      chat("aaaa0002", "Two", noTranscript, {
        workspaceId: "ws2",
        answer: block("aaaa0002", "yes"),
      }),
      chat("aaaa0003", "Three", noTranscript, { workspaceId: "ws3", provider: "codex" }),
      chat("aaaa0004", "Four", noTranscript, {
        workspaceId: "ws4",
        answer: block("aaaa0004", "yes"),
      }),
      chat("aaaa0005", "Five", noTranscript, {
        workspaceId: "ws5",
        answer: block("aaaa0005", "yes"),
      }),
    ]);
    await service.start(["ws1", "ws2", "ws3", "ws4", "ws5"]);
    await vi.waitFor(() => expect(service.state("ws3")?.status).toBe("failed"));
    await vi.waitFor(() => expect(archived).toEqual(["ws1", "ws2"]));
    expect(prompted).toEqual(["aaaa0001", "aaaa0002"]);
    expect(service.state("ws3")?.reason).toBe(
      "Three has no transcript Paseo can read, and its provider has no cheap model to wake it on",
    );
    expect(service.state("ws4")?.reason).toBe(
      "Four has no transcript Paseo can read (none), and one save wakes at most 3 such chats",
    );
    expect(service.state("ws5")?.status).toBe("failed");
  });

  test("a fallback reply without RETIRE keeps the workspace", async () => {
    const { service, archived } = setup([
      chat("a1", "Kiro chat", "needs-reader: no transcript: none", { answer: "Saved it all." }),
    ]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe("Kiro chat replied without RETIRE");
    expect(archived).toEqual([]);
  });

  test("a second start while saving keeps the first run", async () => {
    const { service, readerPrompts } = setup(
      [chat("a1", "Fork build", "needs-reader: newest reply lists open work: x")],
      { timeoutMs: 50 },
    );
    await service.start(["ws1"]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(readerPrompts).toHaveLength(1);
  });
});
