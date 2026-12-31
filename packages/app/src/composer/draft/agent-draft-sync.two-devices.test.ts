import {
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  record as recordOf,
  stringMatching,
} from "fast-check";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentDraft,
  AgentDraftState,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DraftInput } from "@/stores/draft-store";
import {
  AgentDraftSyncController,
  createDraftBase,
  type AgentDraftSyncClient,
  type AgentDraftSyncLocal,
  type LocalDraft,
} from "./agent-draft-sync";

/** As `applyDraftSet` in agent-draft-service.ts, history left out. */
class Server {
  draft: AgentDraft | null = null;
  devices: Device[] = [];
  set(input: Parameters<AgentDraftSyncClient["setAgentDraft"]>[0], from: string) {
    const now = this.draft;
    if (now && now.text === input.text) return { accepted: true, state: this.state() };
    const stale = now !== null && input.baseRevision !== now.revision;
    if (now && stale && input.updatedAt < now.updatedAt) {
      return { accepted: false, state: this.state() };
    }
    this.draft = {
      text: input.text,
      attachments: input.attachments,
      revision: (now?.revision ?? 0) + 1,
      updatedAt: input.updatedAt,
      updatedBy: from,
    };
    const draft = this.draft;
    for (const device of this.devices) device.hear(draft);
    return { accepted: true, state: this.state() };
  }
  state(): AgentDraftState {
    return { draft: this.draft, history: [] };
  }
}

class Device {
  record: LocalDraft | null = null;
  base = createDraftBase();
  online = true;
  link = 40;
  failingFetches = 0;
  private listeners = new Set<() => void>();
  private observer: {
    snapshot(r: { state: AgentDraftState | null }): void;
    update(m: SessionOutboundMessage): void;
  } | null = null;
  controller!: AgentDraftSyncController;
  restored: AgentDraft | null = null;
  constructor(
    readonly name: string,
    readonly server: Server,
    readonly clock = 0,
  ) {
    server.devices.push(this);
    this.open();
  }
  now() {
    return Date.now() + this.clock;
  }
  write(
    input: DraftInput,
    synced: boolean,
    updatedAt = this.now(),
    lifecycle?: LocalDraft["lifecycle"],
  ) {
    this.record = {
      input,
      lifecycle: lifecycle ?? (input.text ? "active" : "abandoned"),
      version: (this.record?.version ?? 0) + 1,
      updatedAt,
      synced,
    };
    for (const listener of this.listeners) listener();
  }
  type(text: string) {
    this.write({ text, attachments: [] }, false);
  }
  send() {
    this.write({ text: "", attachments: [] }, false, this.now(), "sent");
  }
  get text() {
    return this.record?.lifecycle === "active" ? this.record.input.text : "";
  }
  hear(draft: AgentDraft) {
    setTimeout(() => {
      if (!this.online) return;
      this.observer?.update({
        type: "agent.draft.update",
        payload: { agentId: "a", draft },
      } as SessionOutboundMessage);
    }, this.link);
  }
  open() {
    const local: AgentDraftSyncLocal = {
      read: () => this.record,
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
      apply: (input, updatedAt) => this.write(input, true, updatedAt),
      replace: (input) => this.write(input, false),
      base: this.base,
      markSynced: (version) => {
        if (this.record?.version === version) this.record = { ...this.record, synced: true };
      },
      setImageUploadId: () => {},
    };
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const client: AgentDraftSyncClient = {
      observeAgentDraft: () => ({
        subscribe: (next) => {
          this.observer = next;
          return () => {
            this.observer = null;
          };
        },
        release: async () => {},
      }),
      setAgentDraft: async (input) => {
        if (!this.online) throw new DaemonConnectionError("Transport not connected");
        await wait(this.link);
        const result = this.server.set(input, this.name);
        await wait(this.link);
        return result;
      },
      restoreAgentDraft: async () => ({ state: { draft: this.restored, history: [] } }),
      getAgentDraftUpload: async () => {
        if (this.failingFetches > 0) {
          this.failingFetches -= 1;
          throw new Error("Upload not reachable");
        }
        return { data: "" };
      },
      uploadFile: async () => ({ file: null, error: "unused" }),
    };
    this.controller = new AgentDraftSyncController({
      agentId: "a",
      client,
      local,
      media: {
        readImageBytes: async () => new Uint8Array(),
        saveImage: async ({ mimeType }) => ({
          id: "copy",
          mimeType,
          storageType: "web-indexeddb",
          storageKey: "copy",
          createdAt: 0,
        }),
      },
      onHistory: () => {},
      now: () => this.now(),
    });
    this.controller.start();
    if (this.online) this.back();
  }
  back() {
    this.online = true;
    this.observer?.snapshot({ state: this.server.state() });
  }
}

const rest = (ms = 8000) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
});

afterEach(() => vi.useRealTimers());

/** A phone with words written offline, and a laptop with none. */
async function twoDevices(words: string, laptopClock = 0) {
  const server = new Server();
  const phone = new Device("phone", server);
  const laptop = new Device("laptop", server, laptopClock);
  await rest(1000);
  phone.online = false;
  phone.type(words);
  await rest(3000);
  return { server, phone, laptop };
}

it("rule: words written offline stay on both devices when the other one types as the host is back", async () => {
  await assertProperty(
    asyncProperty(
      recordOf({
        theirs: stringMatching(/^[a-z]{2,8}( [a-z]{2,8}){1,6}$/),
        // The phone is back after this many letters.
        backAt: integer({ min: 0, max: 20 }),
        keyMs: integer({ min: 60, max: 600 }),
        laptopClock: integer({ min: -5000, max: 5000 }),
        link: integer({ min: 5, max: 400 }),
      }),
      async ({ theirs, backAt, keyMs, laptopClock, link }) => {
        const mine = "WRITTEN ON THE PHONE";
        const { server, phone, laptop } = await twoDevices(mine, laptopClock);
        phone.link = link;
        for (let end = 0; end < theirs.length; end += 1) {
          if (end === backAt % theirs.length) phone.back();
          laptop.type(laptop.text + theirs[end]);
          await rest(keyMs);
        }
        await rest(30_000);

        expect(phone.text).toBe(laptop.text);
        expect(phone.text).toBe(server.draft?.text);
        expect(phone.text.split(mine)).toHaveLength(2);
        expect(phone.text.replace(mine, "").trim()).toBe(theirs);
      },
    ),
    { numRuns: 200 },
  );
});

it("rule: what he does on the other device with the words it was shown counts on both", async () => {
  await assertProperty(
    asyncProperty(
      recordOf({
        theirs: constantFrom("", "two words"),
        act: constantFrom(
          "sends",
          "sends and types on",
          "empties",
          "changes a word",
          "takes the words out",
        ),
        // As soon as anyone can read the words and act on them.
        after: integer({ min: 2000, max: 15_000 }),
        link: integer({ min: 5, max: 400 }),
        laptopClock: integer({ min: -5000, max: 5000 }),
      }),
      async ({ theirs, act, after, link, laptopClock }) => {
        const { server, phone, laptop } = await twoDevices("a long text", laptopClock);
        phone.link = link;
        if (theirs) laptop.type(theirs);
        await rest(3000);
        phone.back();
        while (!laptop.text.includes("a long text")) await rest(10);
        await rest(after);

        let left = "";
        if (act === "changes a word") {
          left = laptop.text.replace("long", "short");
          laptop.type(left);
        } else if (act === "takes the words out") {
          left = theirs;
          laptop.type(left);
        } else if (act === "empties") {
          laptop.type("");
        } else {
          laptop.send();
          await rest(600);
        }
        if (act === "sends and types on") {
          left = "and one more";
          for (let end = 1; end <= left.length; end += 1) {
            laptop.type(left.slice(0, end));
            await rest(120);
          }
        }
        await rest(30_000);

        expect(laptop.text).toBe(left);
        expect(phone.text).toBe(left);
        expect(server.draft?.text).toBe(left);
      },
    ),
    { numRuns: 200 },
  );
});

it("rule: words he sent never come back into the box, and what he types next stays, on any line", async () => {
  await assertProperty(
    asyncProperty(
      recordOf({
        words: stringMatching(/^[a-z]{1,8}( [a-z]{1,8}){0,3}$/),
        next: stringMatching(/^[a-z]{0,8}$/),
        keyMs: integer({ min: 40, max: 600 }),
        sendsAfter: integer({ min: 0, max: 5000 }),
        typesAfter: integer({ min: 0, max: 8000 }),
        link: integer({ min: 5, max: 6000 }),
      }),
      async ({ words, next, keyMs, sendsAfter, typesAfter, link }) => {
        const server = new Server();
        const phone = new Device("phone", server);
        const laptop = new Device("laptop", server);
        phone.link = link;
        const typeAll = async (text: string) => {
          for (let end = 1; end <= text.length; end += 1) {
            phone.type(text.slice(0, end));
            await rest(keyMs);
            expect(phone.text).toBe(text.slice(0, end));
          }
        };
        await typeAll(words);
        await rest(sendsAfter);
        phone.send();
        for (let ms = 0; ms < typesAfter; ms += 50) {
          await rest(50);
          expect(phone.text).toBe("");
        }
        await typeAll(next);
        for (let ms = 0; ms < 40_000; ms += 250) {
          await rest(250);
          expect(phone.text).toBe(next);
        }

        expect(server.draft?.text).toBe(next);
        expect(laptop.text).toBe(next);
      },
    ),
    { numRuns: 200 },
  );
});

it("keeps his words when the other device sends its own just as he is back", async () => {
  const { phone, laptop } = await twoDevices("from the phone");
  laptop.type("from the laptop");
  await rest(3000);
  phone.back();
  await rest(50);
  laptop.send();
  await rest();

  expect(phone.text).toBe("from the phone");
  expect(laptop.text).toBe("from the phone");
});

it("takes words deleted on the other device from a draft he typed on from offline", async () => {
  const server = new Server();
  const phone = new Device("phone", server);
  const laptop = new Device("laptop", server);
  phone.type("hello");
  await rest(3000);
  phone.online = false;
  phone.type("hello world");
  await rest(3000);
  phone.back();
  await rest(4000);
  laptop.type("hello wor");
  await rest();

  expect(phone.text).toBe("hello wor");
});

it("keeps a short word of the other device that is only a part of his own words", async () => {
  const { phone, laptop } = await twoDevices("look at the notes");
  laptop.type("no");
  await rest(3000);
  phone.back();
  await rest();

  expect(phone.text).toBe("look at the notes\n\nno");
  expect(laptop.text).toBe(phone.text);
});

it("saves what he types after he restored a draft while two drafts waited to be joined", async () => {
  const { server, phone } = await twoDevices("mine");
  server.draft = {
    text: "theirs",
    attachments: [],
    revision: 9,
    updatedAt: Date.now(),
    updatedBy: "laptop",
  };
  phone.type("mine, still typing");
  phone.back();
  await rest(300);
  server.draft = { ...server.draft, text: "restored words", revision: 10, updatedBy: "phone" };
  phone.restored = server.draft;
  await phone.controller.restore("snapshot");
  await rest();
  phone.type("restored words and more");
  await rest();

  expect(phone.text).toBe("restored words and more");
  expect(server.draft.text).toBe("restored words and more");
});

it("does not save a joined draft without the other device's picture when the picture did not load", async () => {
  const { server, phone, laptop } = await twoDevices("mine");
  const picture = {
    kind: "image" as const,
    uploadId: "upload-1",
    value: { fileName: null, mimeType: "image/png" },
  };
  phone.failingFetches = 1;
  server.set(
    {
      agentId: "a",
      text: "look",
      attachments: [picture],
      updatedAt: Date.now(),
      baseRevision: null,
    },
    laptop.name,
  );
  await rest(1000);
  phone.back();
  await rest();

  expect(server.draft?.text).toBe("mine\n\nlook");
  expect(server.draft?.attachments).toEqual([picture]);
});
