import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  array,
  assert,
  asyncProperty,
  boolean,
  constant,
  constantFrom,
  nat,
  oneof,
  record,
} from "fast-check";
import { afterEach, beforeEach, expect, test } from "vitest";

import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { AgentManager } from "./agent-manager.js";
import { toAgentPayload } from "./agent-projections.js";
import type { AgentClient, AgentSessionConfig, AgentStreamEvent } from "./agent-sdk-types.js";
import { loadQuestionProjects, pickHeir } from "./question-elsewhere.js";

let root: string;
let issuedPath: string;
const previousIssued = process.env.QUESTION_ISSUED_FILE;

beforeEach(() => {
  root = createTempDirSync("question-once-");
  issuedPath = join(root, "q-issued.jsonl");
  process.env.QUESTION_ISSUED_FILE = issuedPath;
});

afterEach(() => {
  if (previousIssued === undefined) delete process.env.QUESTION_ISSUED_FILE;
  else process.env.QUESTION_ISSUED_FILE = previousIssued;
});

const ask = (label: string, title = "Storage") =>
  `❓ **${label}** - **${title}**: SQLite or Postgres?\n\n➡️ SQLite`;

// A daemon whose agents answer each prompt with the reply the test queued for them.
function createHost() {
  const replies = new Map<string, string>();
  const base = createTestAgentClient("codex");
  const client: AgentClient = Object.assign(Object.create(base), {
    async createSession(config: AgentSessionConfig) {
      const session = await base.createSession(config);
      const { emit } = session as unknown as { emit: (event: AgentStreamEvent) => void };
      session.startTurn = async () => {
        const turnId = randomUUID();
        const text = replies.get(config.title ?? "") ?? "";
        setTimeout(() => {
          const push = emit.bind(session);
          push({ type: "turn_started", provider: "codex", turnId });
          push({
            type: "timeline",
            provider: "codex",
            turnId,
            item: { type: "assistant_message", text },
          });
          push({ type: "turn_completed", provider: "codex", turnId });
        }, 0);
        return { turnId };
      };
      return session;
    },
  });
  // Storage is per directory, so each host gets its own.
  const storage = new TestAgentStorage(createTempDirSync("question-once-"), createTestLogger());
  const manager = new AgentManager({
    clients: { codex: client },
    registry: storage,
    logger: createTestLogger(),
  });
  let sent = 0;

  async function chat(title: string, project: string) {
    const cwd = join(root, project);
    mkdirSync(cwd, { recursive: true });
    // Main agents, so Pause puts one on hold.
    const agent = await manager.createAgent({ provider: "codex", cwd, title }, undefined, {
      workspaceId: undefined,
      labels: { role: "main" },
    });
    const send = async (message: string, reply: string) => {
      replies.set(title, reply);
      await manager.runAgent(agent.id, message, { clientMessageId: `once-${++sent}` });
      await manager.flush();
    };
    return {
      id: agent.id,
      title,
      send,
      reply: (text: string) => send("continue", text),
    };
  }

  async function state(agentId: string) {
    const live = manager.getAgent(agentId);
    const agent = live ?? (await storage.get(agentId));
    return {
      open: (agent?.openQuestions ?? []).map((question) => question.label),
      elsewhere: agent?.elsewhereQuestions ?? [],
    };
  }

  return { manager, storage, chat, state };
}

test("a question another chat has open makes no box, no purple and marks its line", async () => {
  const host = createHost();
  const voice = await host.chat("Voice manager", "paseo");
  const manager = await host.chat("Paseo manager", "paseo");
  await voice.reply(ask("Q654"));
  await manager.reply(`Passing it on.\n\n${ask("Q654")}`);

  expect((await host.state(voice.id)).open).toEqual(["Q654"]);
  expect((await host.state(manager.id)).open).toEqual([]);
  const payload = toAgentPayload(host.manager.getAgent(manager.id)!);
  expect(payload.openQuestions).toBeUndefined();
  expect(payload.awaitingAnswer).toBeUndefined();
  expect(payload.elsewhereQuestions).toEqual([
    {
      label: "Q654",
      line: "❓ **Q654** - **Storage**: SQLite or Postgres?",
      agentId: voice.id,
      title: "Voice manager",
    },
  ]);

  // Its other questions still open, and count.
  await manager.reply(`${ask("Q654")}\n\n${ask("Q655", "Port")}`);
  expect((await host.state(manager.id)).open).toEqual(["Q655"]);
  expect(toAgentPayload(host.manager.getAgent(manager.id)!).awaitingAnswer).toBe(true);
});

test("the same number in two projects is two questions", async () => {
  const host = createHost();
  const paseo = await host.chat("Paseo", "paseo");
  const school = await host.chat("School", "school");
  await paseo.reply(ask("Q5"));
  await school.reply(ask("Q5"));
  expect((await host.state(paseo.id)).open).toEqual(["Q5"]);
  expect((await host.state(school.id)).open).toEqual(["Q5"]);
});

test("the project `q next` gave a number in beats the folder", async () => {
  const host = createHost();
  const owner = await host.chat("System manager", "homelab");
  const borrower = await host.chat("Borrower", "paseo");
  const other = await host.chat("Other", "fretz");
  const drawn = (agent: string, project: string) =>
    JSON.stringify({ project, n: 9, agent, ts: "2026-12-24T00:00:00Z" });
  writeFileSync(issuedPath, `${drawn(owner.id, "agent-home")}\n${drawn(other.id, "fretz")}\n`);

  await owner.reply(ask("Q9"));
  // Never drew Q9, so it repeats the owner's, whatever its folder says.
  await borrower.reply(ask("Q9"));
  // Drew its own Q9 for its own project.
  await other.reply(ask("Q9"));

  expect((await host.state(borrower.id)).open).toEqual([]);
  expect((await host.state(other.id)).open).toEqual(["Q9"]);
});

test("a worktree and its repository are one project", async () => {
  const repo = join(root, "app");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  mkdirSync(repo);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "start");
  git("worktree", "add", "-q", join(root, "app-fix"));
  const projectOf = await loadQuestionProjects();
  await expect(projectOf({ id: "a", cwd: join(root, "app-fix") }, "Q1")).resolves.toEqual({
    project: "app",
    drawn: false,
  });
});

test("after the first chat drops it or is answered, a re-ask opens", async () => {
  const host = createHost();
  const first = await host.chat("First", "paseo");
  const second = await host.chat("Second", "paseo");
  await first.reply(ask("Q1"));
  await second.reply(ask("Q1"));
  await first.reply("✖️ Q1: dropped, no longer needed");
  // Dropped by the chat that owned it: it does not come back on its own.
  expect((await host.state(second.id)).open).toEqual([]);
  await second.reply(ask("Q1"));
  expect(await host.state(second.id)).toEqual({ open: ["Q1"], elsewhere: [] });

  await second.send("Q1 yes", "Done.");
  await first.reply(ask("Q1"));
  expect((await host.state(first.id)).open).toEqual(["Q1"]);
});

test("a handover works whichever side speaks first", async () => {
  const host = createHost();
  const old = await host.chat("Old", "paseo");
  const next = await host.chat("Next", "paseo");
  await old.reply(`${ask("Q1")}\n\n${ask("Q2", "Port")}`);

  // The old chat lets go first.
  await old.reply("✖️ Q1: moved to Next");
  await next.reply(ask("Q1"));
  // The new chat asks before the old one let go.
  await next.reply(ask("Q2", "Port"));
  await old.reply("✖️ Q2 → moved to Next");

  expect((await host.state(old.id)).open).toEqual([]);
  expect((await host.state(next.id)).open.toSorted()).toEqual(["Q1", "Q2"]);
  expect((await host.state(next.id)).elsewhere).toEqual([]);
});

test("archiving the first chat opens the question where it was asked meanwhile", async () => {
  const host = createHost();
  const first = await host.chat("First", "paseo");
  const second = await host.chat("Second", "paseo");
  await first.reply(ask("Q1"));
  await second.reply(ask("Q1"));
  await host.manager.archiveAgent(first.id);
  await host.manager.flush();
  expect(await host.state(second.id)).toEqual({ open: ["Q1"], elsewhere: [] });

  // Unarchived, the first chat does not bring a second box.
  await host.manager.unarchiveSnapshot(first.id);
  expect((await host.state(first.id)).open).toEqual([]);
  expect((await host.state(first.id)).elsewhere).toMatchObject([{ agentId: second.id }]);
});

test("two chats asking at the same moment make one box", async () => {
  const host = createHost();
  const first = await host.chat("First", "paseo");
  const second = await host.chat("Second", "paseo");
  await Promise.all([first.reply(ask("Q1")), second.reply(ask("Q1"))]);
  const open = [...(await host.state(first.id)).open, ...(await host.state(second.id)).open];
  expect(open).toEqual(["Q1"]);
});

test("a chat on hold keeps no question, and after Resume one box stays", async () => {
  const host = createHost();
  const voice = await host.chat("Voice manager", "paseo");
  const manager = await host.chat("Paseo manager", "paseo");
  await voice.reply(ask("Q654"));
  await manager.reply(ask("Q654"));

  await host.manager.setPaused(voice.id, true);
  expect((await host.state(manager.id)).open).toEqual(["Q654"]);
  expect((await host.state(voice.id)).open).toEqual(["Q654"]);

  await host.manager.setPaused(voice.id, false);
  expect((await host.state(voice.id)).open).toEqual(["Q654"]);
  expect(await host.state(manager.id)).toEqual({
    open: [],
    elsewhere: [
      expect.objectContaining({
        line: "❓ **Q654** - **Storage**: SQLite or Postgres?",
        agentId: voice.id,
        title: "Voice manager",
      }),
    ],
  });
});

test("a question first asked while its keeper is on hold opens, and an answer closes both", async () => {
  const host = createHost();
  const voice = await host.chat("Voice manager", "paseo");
  const manager = await host.chat("Paseo manager", "paseo");
  await voice.reply(ask("Q654"));
  await host.manager.setPaused(voice.id, true);
  await manager.reply(ask("Q654"));
  expect((await host.state(manager.id)).open).toEqual(["Q654"]);

  await manager.send("Q654 a", "Noted.");
  await host.manager.setPaused(voice.id, false);
  expect((await host.state(voice.id)).open).toEqual([]);
  expect((await host.state(manager.id)).open).toEqual([]);
});

test("with chats on hold and resumed, the owner is never asked one question twice", async () => {
  const chatIndex = nat({ max: 2 });
  const kind = constantFrom("ask" as const, "answer" as const, "hold" as const, "resume" as const);
  await assert(
    asyncProperty(
      array(record({ kind, chat: chatIndex }), { minLength: 6, maxLength: 20 }),
      async (steps) => {
        const host = createHost();
        const chats = [];
        for (let i = 0; i < 3; i += 1) {
          chats.push(await host.chat(`chat-${randomUUID()}`, "paseo"));
        }
        const held = new Set<number>();
        // Asked and not answered: some chat must still have it.
        let asked = false;
        for (const step of steps) {
          const chat = chats[step.chat];
          if (step.kind === "hold") {
            await host.manager.setPaused(chat.id, true);
            held.add(step.chat);
          } else if (step.kind === "resume") {
            await host.manager.setPaused(chat.id, false);
            held.delete(step.chat);
          } else if (held.has(step.chat)) {
            continue;
          } else if (step.kind === "ask") {
            await chat.reply(ask("Q1"));
            asked = true;
          } else if ((await host.state(chat.id)).open.includes("Q1")) {
            await chat.send("Q1 a", "Noted.");
            asked = false;
          }
          const showing = [];
          for (const [index, each] of chats.entries()) {
            if ((await host.state(each.id)).open.includes("Q1")) showing.push(index);
          }
          expect(showing.filter((index) => !held.has(index)).length).toBeLessThanOrEqual(1);
          expect(showing.length > 0).toBe(asked);
        }
      },
    ),
    { numRuns: 60 },
  );
}, 120_000);

test("a moved question goes to the chat the line names", () => {
  const waiting = (id: string, askedAt: string) => ({
    id,
    elsewhere: [
      {
        label: "Q1",
        line: "",
        agentId: "keeper",
        title: "",
        waiting: { id: "Q1", label: "Q1", title: "t", body: "", pick: null, askedAt },
      },
    ],
  });
  const chats = [
    waiting("aaaaaaaa-0000-4000-8000-000000000001", "2026-01-01"),
    waiting("bbbbbbbb-0000-4000-8000-000000000002", "2026-01-02"),
  ];
  const heir = (line?: string) => pickHeir(chats, "keeper", "Q1", line)?.id.slice(0, 8);
  expect(heir()).toBe("bbbbbbbb");
  expect(heir(`✖️ Q1: moved to paseo://h/srv/agent/${chats[0].id}`)).toBe("aaaaaaaa");
  // The named chat has not asked yet: nobody else takes it.
  expect(heir("✖️ Q1: moved to cccccccc")).toBeUndefined();
});

type Step =
  | { kind: "ask" | "drop" | "move" | "answer" | "archive" | "unarchive"; chat: number; q: number }
  | { kind: "together"; chat: number; other: number; q: number };

const CHATS = 4;
const PROJECTS = ["paseo", "other"];
const LABELS = ["Q1", "Q2"];
const chatIndex = nat({ max: CHATS - 1 });
const labelIndex = nat({ max: LABELS.length - 1 });
const turnKind = constantFrom("ask" as const, "drop" as const, "move" as const, "answer" as const);
const shelveKind = constantFrom("archive" as const, "unarchive" as const);
const step = oneof(
  { weight: 8, arbitrary: record({ kind: turnKind, chat: chatIndex, q: labelIndex }) },
  { weight: 2, arbitrary: record({ kind: shelveKind, chat: chatIndex, q: labelIndex }) },
  {
    weight: 1,
    arbitrary: record({
      kind: constant("together" as const),
      chat: chatIndex,
      other: chatIndex,
      q: labelIndex,
    }),
  },
);

interface Host {
  manager: AgentManager;
  state: (agentId: string) => Promise<{ open: Array<string | null> }>;
}

interface PropertyChat {
  id: string;
  project: string;
  reply: (text: string) => Promise<void>;
  send: (message: string, reply: string) => Promise<void>;
}

// What should be true, kept beside the real daemon: who shows each (project, label), and who asked
// it meanwhile, from whom.
class Model {
  private readonly keeper = new Map<string, number>();
  private readonly waiting = new Map<string, Map<number, number>>();
  private readonly archived = new Set<number>();
  private readonly shelved = new Map<number, string[]>();

  constructor(
    private readonly host: Host,
    private readonly chats: readonly PropertyChat[],
  ) {}

  async run(next: Step): Promise<void> {
    if (next.kind === "archive") await this.archive(next.chat);
    else if (next.kind === "unarchive") await this.unarchive(next.chat);
    // A chat that was archived once has no session left; only the owner can still answer it.
    else if (this.shelved.has(next.chat)) await this.close(next);
    else if (next.kind === "together") {
      await this.together(next.chat, next.other, LABELS[next.q]);
    } else await this.turn(next.kind, next.chat, LABELS[next.q]);
  }

  async check(): Promise<void> {
    for (const key of PROJECTS.flatMap((project) => LABELS.map((label) => `${project} ${label}`))) {
      const expected = this.keeper.get(key);
      expect(await this.showing(key)).toEqual(expected === undefined ? [] : [expected]);
    }
  }

  private async showing(key: string): Promise<number[]> {
    const [project, label] = key.split(" ");
    const showing = [];
    for (const [chat, { id, project: its }] of this.chats.entries()) {
      if (this.archived.has(chat) || its !== project) continue;
      if ((await this.host.state(id)).open.includes(label)) showing.push(chat);
    }
    return showing;
  }

  private key(chat: number, label: string): string {
    return `${this.chats[chat].project} ${label}`;
  }

  private waiters(key: string): Map<number, number> {
    const waiters = this.waiting.get(key) ?? new Map<number, number>();
    this.waiting.set(key, waiters);
    return waiters;
  }

  private asks(chat: number, key: string): void {
    const holder = this.keeper.get(key);
    if (holder === chat) return;
    if (holder === undefined) {
      this.keeper.set(key, chat);
      this.waiters(key).delete(chat);
    } else this.waiters(key).set(chat, holder);
  }

  // The keeper let go without an answer: one of the chats that asked it while the keeper had it
  // shows it now.
  private async handsOver(from: number, key: string): Promise<void> {
    this.keeper.delete(key);
    const candidates = [...this.waiters(key)].flatMap(([chat, had]) =>
      had === from && !this.archived.has(chat) ? [chat] : [],
    );
    if (candidates.length === 0) return;
    const heirs = (await this.showing(key)).filter((chat) => candidates.includes(chat));
    expect(heirs).toHaveLength(1);
    this.keeper.set(key, heirs[0]);
    this.waiters(key).delete(heirs[0]);
    for (const [chat, had] of this.waiters(key)) {
      if (had === from && !this.archived.has(chat)) this.waiters(key).set(chat, heirs[0]);
    }
  }

  private async turn(
    kind: "ask" | "drop" | "move" | "answer",
    chat: number,
    label: string,
  ): Promise<void> {
    const key = this.key(chat, label);
    const keeps = this.keeper.get(key) === chat;
    const actor = this.chats[chat];
    if (kind === "ask") {
      await actor.reply(ask(label));
      this.asks(chat, key);
    } else if (kind === "answer") {
      if (!keeps) return;
      await actor.send(`${label} yes`, "Noted.");
      this.keeper.delete(key);
    } else {
      await actor.reply(`✖️ ${label}: ${kind === "drop" ? "dropped" : "moved to another chat"}`);
      this.waiters(key).delete(chat);
      if (!keeps) return;
      if (kind === "drop") this.keeper.delete(key);
      else await this.handsOver(chat, key);
    }
  }

  private async close(next: Step): Promise<void> {
    const label = LABELS[next.q];
    const key = this.key(next.chat, label);
    if (next.kind !== "answer" || this.keeper.get(key) !== next.chat) return;
    await this.host.manager.closeOpenQuestions(this.chats[next.chat].id, [label]);
    this.keeper.delete(key);
  }

  private async together(chat: number, other: number, label: string): Promise<void> {
    if (other === chat || this.shelved.has(other)) return;
    await Promise.all([this.chats[chat].reply(ask(label)), this.chats[other].reply(ask(label))]);
    const key = this.key(chat, label);
    // Either of the two may be first.
    const otherFirst =
      this.key(other, label) === key &&
      !this.keeper.has(key) &&
      (await this.host.state(this.chats[other].id)).open.includes(label);
    for (const each of otherFirst ? [other, chat] : [chat, other]) {
      this.asks(each, this.key(each, label));
    }
  }

  private async archive(chat: number): Promise<void> {
    if (this.archived.has(chat)) return;
    await this.host.manager.archiveAgent(this.chats[chat].id);
    await this.host.manager.flush();
    this.archived.add(chat);
    const held = [...this.keeper].flatMap(([key, holder]) => (holder === chat ? [key] : []));
    this.shelved.set(chat, held);
    for (const key of held) await this.handsOver(chat, key);
  }

  private async unarchive(chat: number): Promise<void> {
    if (!this.archived.has(chat)) return;
    await this.host.manager.unarchiveSnapshot(this.chats[chat].id);
    this.archived.delete(chat);
    for (const key of this.shelved.get(chat) ?? []) this.asks(chat, key);
  }
}

test("no question is ever open twice, and none that is still asked is open nowhere", async () => {
  await assert(
    asyncProperty(
      array(boolean(), { minLength: CHATS, maxLength: CHATS }),
      array(step, { minLength: 8, maxLength: 30 }),
      async (inSecondProject, steps) => {
        const host = createHost();
        const chats: PropertyChat[] = [];
        for (let i = 0; i < CHATS; i += 1) {
          const project = PROJECTS[inSecondProject[i] ? 1 : 0];
          chats.push({ ...(await host.chat(`chat-${randomUUID()}`, project)), project });
        }
        const model = new Model(host, chats);
        for (const next of steps) {
          await model.run(next);
          await model.check();
        }
      },
    ),
    { numRuns: 40 },
  );
}, 120_000);
