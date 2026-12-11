import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { SaveBeforeArchive, type SaveChat } from "./service.js";

const OPEN_REPLY = "Build is green.\n\nLeft to do:\n- **You:** install the Mac app (C4)\n";
const CLEAN_REPLY = "All merged.\n\nLeft to do: Nothing left.";

interface FakeChat extends SaveChat {
  reply: string;
  /** The reply the chat gives to the save prompt; undefined: it never answers. */
  answer?: string;
}

function setup(chats: FakeChat[], options: { timeoutMs?: number } = {}) {
  const replies = new Map(chats.map((chat) => [chat.agentId, chat.reply]));
  const prompted: string[] = [];
  const archived: string[] = [];
  const published: string[][] = [];
  const service = new SaveBeforeArchive({
    listChats: async () => chats,
    readReply: async (agentId) => replies.get(agentId) ?? null,
    sendPrompt: async (agentId, text) => {
      expect(text).toContain("RETIRE <your short id>");
      prompted.push(agentId);
    },
    waitForTurnEnd: (agentId, signal) => {
      const answer = chats.find((chat) => chat.agentId === agentId)?.answer;
      if (answer === undefined) {
        return new Promise<"idle">((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      replies.set(agentId, answer);
      return Promise.resolve("idle");
    },
    archive: async (workspaceId) => {
      archived.push(workspaceId);
    },
    publish: async (workspaceIds) => {
      published.push(workspaceIds);
    },
    logger: pino({ level: "silent" }),
    timeoutMs: options.timeoutMs,
  });
  return { service, prompted, archived, published };
}

const chat = (agentId: string, title: string, reply: string, answer?: string): FakeChat => ({
  agentId,
  title,
  subagents: [],
  reply,
  answer,
});

describe("SaveBeforeArchive", () => {
  test("lists only chats whose reply leaves work open", async () => {
    const { service } = setup([
      chat("a1", "Fork build", OPEN_REPLY),
      chat("b2", "Sidebar rail", CLEAN_REPLY),
      chat("c3", "Done chat", `${OPEN_REPLY}\nRETIRE c3c3c3c3\nSure: yes`),
    ]);
    expect(await service.openWork("ws1")).toEqual([
      { agentId: "a1", title: "Fork build", items: ["You: install the Mac app (C4)"] },
    ]);
  });

  test("archives once every open chat replies RETIRE with Sure: yes", async () => {
    const { service, prompted, archived } = setup([
      chat("a1", "Fork build", OPEN_REPLY, "RETIRE a1a1a1a1\nSaved: decisions\nSure: yes"),
      chat("b2", "Sidebar rail", CLEAN_REPLY),
    ]);
    expect(await service.start(["ws1"])).toEqual(["ws1"]);
    expect(service.state("ws1")?.status).toBe("saving");
    await vi.waitFor(() => expect(archived).toEqual(["ws1"]));
    expect(prompted).toEqual(["a1"]);
    expect(service.state("ws1")).toBeNull();
  });

  test("keeps the workspace and says why when a chat is not sure", async () => {
    const { service, archived } = setup([
      chat("a1", "Fork build", OPEN_REPLY, "RETIRE a1a1a1a1\nSure: no, Q12 is still open"),
    ]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe("Fork build says Sure: no, Q12 is still open");
    expect(archived).toEqual([]);
  });

  test("a reply without RETIRE fails the save", async () => {
    const { service, archived } = setup([chat("a1", "Fork build", OPEN_REPLY, "Saved it all.")]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe("Fork build replied without RETIRE");
    expect(archived).toEqual([]);
  });

  test("no reply before the limit fails the save", async () => {
    const { service, archived } = setup([chat("a1", "Fork build", OPEN_REPLY)], {
      timeoutMs: 20,
    });
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(service.state("ws1")?.reason).toBe("Fork build sent no RETIRE in 0 minutes");
    expect(archived).toEqual([]);
  });

  test("a second start while saving keeps the first run", async () => {
    const { service, prompted } = setup([chat("a1", "Fork build", OPEN_REPLY)], {
      timeoutMs: 50,
    });
    await service.start(["ws1"]);
    await service.start(["ws1"]);
    await vi.waitFor(() => expect(service.state("ws1")?.status).toBe("failed"));
    expect(prompted).toEqual(["a1"]);
  });
});
