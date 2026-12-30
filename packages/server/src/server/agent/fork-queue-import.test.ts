import { afterEach, beforeEach, describe, expect, test } from "vitest";
import path from "node:path";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import { promises as fs } from "node:fs";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createMemoryAgentMessageQueueStore,
  type AgentMessageQueueStore,
  type EnqueueStoreInput,
} from "./agent-messages/index.js";
import { TestAgentStorage as AgentStorage } from "../test-utils/agent-storage.js";
import { importForkQueuedMessages } from "./fork-queue-import.js";

const timestamp = "2026-12-01T00:00:00.000Z";
const pngBase64 = Buffer.from("png-bytes").toString("base64");

describe("importForkQueuedMessages", () => {
  let tmpDir: string;
  let storagePath: string;
  const logger = createTestLogger();

  beforeEach(() => {
    tmpDir = createTempDirSync("fork-queue-import-", { cleanup: "manual" });
    storagePath = path.join(tmpDir, "agents");
  });

  afterEach(() => {
    removeTempDirSync(tmpDir);
  });

  /** Writes an agent record the way a fork daemon left it: a JSON file with the queue on it. */
  async function writeForkRecord(
    agentId: string,
    fork: { queuedMessages: unknown[]; queuePaused?: boolean },
  ): Promise<void> {
    await fs.mkdir(path.join(storagePath, "project"), { recursive: true });
    const record = {
      id: agentId,
      provider: "codex",
      cwd: tmpDir,
      createdAt: timestamp,
      updatedAt: timestamp,
      labels: {},
      title: "Fork chat",
      ...fork,
    };
    await fs.writeFile(
      path.join(storagePath, "project", `${agentId}.json`),
      JSON.stringify(record),
    );
  }

  async function runImport(
    store: AgentMessageQueueStore,
    storage = new AgentStorage(storagePath, logger),
  ): Promise<AgentStorage> {
    await storage.initialize();
    await importForkQueuedMessages({ storage, store, paseoHome: tmpDir, logger });
    return storage;
  }

  const forkMessages = [
    {
      id: "q-1",
      text: "after this, run the tests",
      createdAt: "2026-12-01T00:00:01.000Z",
      images: [{ data: pngBase64, mimeType: "image/png" }],
      attachments: [],
    },
    {
      id: "q-2",
      text: "then open a PR",
      createdAt: "2026-12-01T00:00:02.000Z",
      images: [],
      attachments: [],
    },
  ];

  test("a paused fork queue arrives held, in order, with its image as an uploaded file", async () => {
    await writeForkRecord("agent-1", {
      queuedMessages: forkMessages,
      queuePaused: true,
    });
    const store = createMemoryAgentMessageQueueStore();

    const storage = await runImport(store);

    const items = await store.listByRecipient("agent-1");
    expect(items.map((item) => [item.id, item.text, item.held, item.state])).toEqual([
      ["q-1", "after this, run the tests", true, "queued"],
      ["q-2", "then open a PR", true, "queued"],
    ]);
    const [image] = items[0]!.attachments;
    expect(image).toMatchObject({
      type: "uploaded_file",
      role: "image",
      mimeType: "image/png",
    });
    expect(image?.type === "uploaded_file" && (await fs.readFile(image.path, "utf8"))).toBe(
      "png-bytes",
    );
    // The record moved without the old queue, and keeps everything else.
    const stored = await storage.get("agent-1");
    expect(stored).not.toHaveProperty("queuedMessages");
    expect(stored).not.toHaveProperty("queuePaused");
    expect(stored?.title).toBe("Fork chat");
    expect(await storage.listForkQueues()).toEqual(new Map());
  });

  test("an unpaused fork queue arrives ready to send", async () => {
    await writeForkRecord("agent-1", { queuedMessages: forkMessages });
    const store = createMemoryAgentMessageQueueStore();

    await runImport(store);

    expect((await store.listByRecipient("agent-1")).map((item) => item.held)).toEqual([
      false,
      false,
    ]);
  });

  test("a failed import keeps the old queue, and a retry does not double what landed", async () => {
    await writeForkRecord("agent-1", { queuedMessages: forkMessages });
    const store = createMemoryAgentMessageQueueStore();
    const failSecond: AgentMessageQueueStore = {
      ...store,
      enqueue: (input: EnqueueStoreInput) =>
        input.id === "q-2" ? Promise.reject(new Error("disk full")) : store.enqueue(input),
    };

    const storage = await runImport(failSecond);

    expect((await store.listByRecipient("agent-1")).map((item) => item.id)).toEqual(["q-1"]);
    expect((await storage.listForkQueues()).get("agent-1")?.messages).toHaveLength(2);

    await runImport(store, storage);

    expect((await store.listByRecipient("agent-1")).map((item) => item.id)).toEqual(["q-1", "q-2"]);
    expect(await storage.listForkQueues()).toEqual(new Map());
  });
});
