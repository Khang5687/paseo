import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import {
  SideTopicSchema,
  type SideTopic,
  type SideTopicEntry,
} from "@getpaseo/protocol/side-topics/schemas";

import { writeFileAtomic } from "../atomic-file.js";
import {
  AskAgentThreads,
  type AskAgentManager,
  type AskThreadClosedEvent,
  type AskThreadSettings,
  type OpeningPromptInput,
} from "../agent/ask-agent.js";
import type { AgentManager, AgentManagerEvent } from "../agent/agent-manager.js";

export type SideTopicChange =
  | { kind: "upsert"; topic: SideTopic }
  | { kind: "remove"; topicId: string };

/** Makes the chat behind "Make it a chat"; returns its agent id. */
export type MakeSideTopicChat = (input: {
  sourceAgentId: string;
  topicTitle: string;
  talk: string;
}) => Promise<string>;

export interface SideTopicsServiceOptions {
  paseoHome: string;
  logger: Logger;
  manager: AskAgentManager & Pick<AgentManager, "subscribe">;
  makeChat: MakeSideTopicChat;
  /** Live copies one chat keeps at once; the topic asked longest ago sleeps first. */
  liveCopiesPerChat?: number;
  /** Overrides for the side copies' thread limits (tests). */
  threadSettings?: Partial<AskThreadSettings>;
}

export const SIDE_TOPICS_FILE = "side-topics.json";
const SIDE_FORKS_FILE = "side-topics-open-forks.json";
export const DEFAULT_LIVE_COPIES_PER_CHAT = 3;

/**
 * Side copies get their own thread pool, apart from the ask_agent copies agents use. A copy that
 * reaches a limit closes; the topic sleeps, and its next question makes a fresh copy.
 */
const SIDE_THREAD_SETTINGS: Partial<AskThreadSettings> = {
  maxRounds: 20,
  // A safety cap for the whole host; the real limit is per chat.
  maxOpenThreads: 30,
  idleTimeoutMs: 10 * 60_000,
  // The panel shows the whole answer; nothing is paged.
  replyCharLimit: 200_000,
  replyStoreChars: 400_000,
};

const TITLE_LIMIT = 32;
const HANDOVER_CHAR_LIMIT = 24_000;
const LOCAL_SUMMARY_LIMIT = 400;
const ASKER_PREFIX = "btw:";

const SUMMARY_PROMPT =
  "[Paseo by the way] The user pressed “Send to chat”. Write a short note, one to three " +
  "sentences, that tells the original you what this side talk found or decided and what, if " +
  "anything, to do about it. Write it as the user speaking to the agent. Plain text only, no " +
  "preamble.";

const SideTopicsFileSchema = z.object({ topics: z.array(z.unknown()) });

function buildSideOpeningPrompt(input: OpeningPromptInput): string {
  const parts = [
    "[Paseo by the way] This is a temporary copy of your conversation, made so the user can " +
      "ask you a side question (“by the way”) without interrupting you. The original you keeps " +
      "working and never sees this side talk. This copy stays open for follow-up questions in " +
      "the same side topic and remembers them.",
    "Answer from what you already know. Read anything you need: files, chats, agent status. You " +
      "may ask other agents with ask_agent. If the conversation stops in the middle of a task, do " +
      "not continue the task; the original is doing it. Do not edit files or run commands that " +
      "change anything; tools that change things are blocked. If the user wants something " +
      "changed, say so: “Make it a chat” turns this side topic into a chat that can do the work, " +
      "and “Send to chat” passes a note to the original.",
    "Lead with the direct answer in plain, short words. Add details only when the question " +
      "needs them.",
  ];
  if (input.handover) {
    parts.push(
      "",
      "Earlier talk in this side topic, with an older copy of you that has since closed. You " +
        "are a fresh copy and know the agent's latest work:",
      input.handover,
    );
  }
  parts.push("", "Question:", input.question);
  return parts.join("\n");
}

function topicTitle(question: string): string {
  const text = question
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[?.!\s]+$/, "");
  const capped = text.charAt(0).toUpperCase() + text.slice(1);
  if (capped.length <= TITLE_LIMIT) return capped;
  const cut = capped.slice(0, TITLE_LIMIT);
  const space = cut.lastIndexOf(" ");
  return `${(space > TITLE_LIMIT / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The question-and-answer lines of a topic, oldest first, as plain talk for a prompt. */
function formatTalk(entries: readonly SideTopicEntry[], limit: number): string {
  const lines = entries.flatMap((item) => {
    if (item.kind === "question") return [`You: ${item.text}`];
    if (item.kind === "answer") return [`Copy: ${item.text}`];
    return [];
  });
  let text = lines.join("\n\n");
  if (text.length > limit) text = `…${text.slice(text.length - limit)}`;
  return text;
}

function closeNotice(reason: string): string | null {
  switch (reason) {
    case "idle too long":
      return "Copy closed: no question for 10 minutes. Your talk is kept; the next question makes a fresh copy.";
    case "round limit reached":
      return "Copy closed after its question limit. Your talk is kept; the next question makes a fresh copy.";
    case "the copy got full and compacted":
      return "Copy got full and closed. Your talk is kept; the next question makes a fresh copy.";
    case "an agent was archived":
      return "Copy closed: the chat was archived.";
    default:
      return null;
  }
}

/**
 * "By the way" side topics, saved in `$PASEO_HOME/side-topics.json`. Each topic talks to its own
 * forked copy of the chat (an ask_agent thread in a pool of its own). A topic outlives its copy:
 * when the copy closes, the topic sleeps, and its next question makes a fresh copy and hands it
 * the earlier talk.
 */
export class SideTopicsService {
  private readonly filePath: string;
  private readonly logger: Logger;
  private readonly threads: AskAgentThreads;
  private readonly makeChatFn: MakeSideTopicChat;
  private readonly liveCopiesPerChat: number;
  private readonly topics = new Map<string, SideTopic>();
  private readonly listeners = new Set<(change: SideTopicChange) => void>();
  /** Topics whose copy is busy with a question or a summary. */
  private readonly busy = new Set<string>();
  /** Closes this service asked for, with the notice to show (null: none). */
  private readonly expectedCloses = new Map<string, string | null>();
  private readonly lastAskedAt = new Map<string, number>();
  private readonly copyClosedListeners = new Set<(copyId: string) => void>();
  private writeChain: Promise<void> = Promise.resolve();
  private stopWatching: Array<() => void> = [];
  private stopping = false;

  constructor(options: SideTopicsServiceOptions) {
    this.filePath = path.join(options.paseoHome, SIDE_TOPICS_FILE);
    this.logger = options.logger.child({ module: "side-topics" });
    this.makeChatFn = options.makeChat;
    this.liveCopiesPerChat = options.liveCopiesPerChat ?? DEFAULT_LIVE_COPIES_PER_CHAT;
    this.threads = new AskAgentThreads(options.manager, this.logger, {
      paseoHome: options.paseoHome,
      settings: { ...SIDE_THREAD_SETTINGS, ...options.threadSettings },
      forksFileName: SIDE_FORKS_FILE,
      openingPrompt: buildSideOpeningPrompt,
    });
    this.stopWatching.push(
      this.threads.onThreadClosed((event) => this.handleCopyClosed(event)),
      options.manager.subscribe((event) => this.handleAgentEvent(event), { replayState: false }),
    );
  }

  /** Load saved topics. No copy outlives a daemon, so every topic starts asleep. */
  async start(): Promise<void> {
    await this.threads.loadLeftovers();
    void this.threads.discardLeftovers();
    const now = new Date().toISOString();
    let changed = false;
    for (const topic of await this.load()) {
      let next = topic;
      if (topic.answering) {
        next = {
          ...topic,
          answering: false,
          entries: [
            ...topic.entries,
            entry("error", "Paseo restarted before the answer came. Ask again.", now),
          ],
          updatedAt: now,
        };
        changed = true;
      }
      if (next.copy === "live") {
        next = { ...next, copy: "asleep" };
        changed = true;
      }
      this.topics.set(next.id, next);
    }
    if (changed) await this.persist();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const stop of this.stopWatching) stop();
    this.stopWatching = [];
    await this.threads.closeAll();
    await this.writeChain;
  }

  /** The chat was archived: its side copies close; its topics stay for when it comes back. */
  async handleAgentArchived(agentId: string): Promise<void> {
    await this.threads.handleAgentArchived(agentId);
  }

  /** True while the agent is a live side copy: reads and ask_agent only. */
  isCopy(agentId: string): boolean {
    return this.threads.isCopy(agentId);
  }

  /** Called with the copy's agent id when a side copy is gone. */
  onCopyClosed(listener: (copyId: string) => void): () => void {
    this.copyClosedListeners.add(listener);
    return () => {
      this.copyClosedListeners.delete(listener);
    };
  }

  list(): SideTopic[] {
    return [...this.topics.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(topicId: string): SideTopic | null {
    return this.topics.get(topicId) ?? null;
  }

  subscribe(listener: (change: SideTopicChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Save the question and start the answer. `answered` settles once the answer (or the error) is
   * saved on the topic; it never rejects.
   */
  async ask(input: {
    agentId: string;
    topicId?: string;
    question: string;
  }): Promise<{ topic: SideTopic; answered: Promise<SideTopic | null> }> {
    const question = input.question.trim();
    if (!question) throw new Error("Type a question first.");
    const existing = input.topicId ? this.requireTopic(input.topicId) : null;
    if (existing) {
      if (existing.agentId !== input.agentId) {
        throw new Error("That side topic belongs to another chat.");
      }
      this.assertOpen(existing);
      if (this.busy.has(existing.id)) {
        throw new Error("This side topic is still answering. Wait for that answer first.");
      }
    }
    const now = new Date().toISOString();
    const base: SideTopic = existing ?? {
      id: `btw_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      agentId: input.agentId,
      title: topicTitle(question),
      status: "open",
      copy: "asleep",
      answering: false,
      copyMadeAt: null,
      sourceTurnsSince: 0,
      unread: false,
      movedToAgentId: null,
      entries: [],
      createdAt: now,
      updatedAt: now,
    };
    const askerId = ASKER_PREFIX + base.id;
    const live = this.threads.openThreadId(askerId, base.agentId) !== null;
    const earlierQuestions = base.entries.filter((e) => e.kind === "question").length;
    const handover =
      !live && earlierQuestions > 0 ? formatTalk(base.entries, HANDOVER_CHAR_LIMIT) : undefined;
    const added: SideTopicEntry[] = [];
    if (handover) {
      added.push(
        entry(
          "notice",
          `Fresh copy of the chat. Your ${earlierQuestions} earlier ${
            earlierQuestions === 1 ? "question was" : "questions were"
          } handed over.`,
          now,
        ),
      );
    }
    added.push(entry("question", question, now));
    const topic: SideTopic = {
      ...base,
      answering: true,
      entries: [...base.entries, ...added],
      ...(live ? {} : { copyMadeAt: now, sourceTurnsSince: 0 }),
      updatedAt: now,
    };
    this.busy.add(topic.id);
    this.lastAskedAt.set(topic.id, Date.now());
    if (!existing) this.topics.set(topic.id, topic);
    await this.save(topic);
    const answered = this.answer(topic.id, askerId, question, live, handover);
    return { topic, answered };
  }

  private async answer(
    topicId: string,
    askerId: string,
    question: string,
    live: boolean,
    handover: string | undefined,
  ): Promise<SideTopic | null> {
    let added: SideTopicEntry;
    let answered = false;
    try {
      const agentId = this.requireTopic(topicId).agentId;
      if (!live) await this.makeRoom(agentId, topicId);
      const result = await this.threads.ask({ agentId, askerId, question, handover });
      added = entry("answer", result.answer, new Date().toISOString());
      answered = true;
    } catch (error) {
      added = entry(
        "error",
        `No answer: ${error instanceof Error ? error.message : String(error)}`,
        new Date().toISOString(),
      );
    } finally {
      this.busy.delete(topicId);
    }
    const current = this.topics.get(topicId);
    // Closed with ✕ while answering: nothing left to save.
    if (!current) return null;
    const copyLive = this.threads.openThreadId(askerId, current.agentId) !== null;
    const next: SideTopic = {
      ...current,
      answering: false,
      copy: copyLive ? "live" : "asleep",
      unread: answered ? true : current.unread,
      entries: [...current.entries, added],
      updatedAt: added.at,
    };
    await this.save(next);
    return next;
  }

  /** Keep at most `liveCopiesPerChat` live copies in this chat: the topic asked longest ago sleeps. */
  private async makeRoom(agentId: string, exceptTopicId: string): Promise<void> {
    const live = [...this.topics.values()].filter(
      (topic) =>
        topic.agentId === agentId &&
        topic.id !== exceptTopicId &&
        this.threads.openThreadId(ASKER_PREFIX + topic.id, agentId) !== null,
    );
    const excess = live.length - (this.liveCopiesPerChat - 1);
    if (excess <= 0) return;
    const idle = live.filter((topic) => !this.busy.has(topic.id));
    idle.sort(
      (a, b) =>
        (this.lastAskedAt.get(a.id) ?? Date.parse(a.updatedAt)) -
        (this.lastAskedAt.get(b.id) ?? Date.parse(b.updatedAt)),
    );
    for (const topic of idle.slice(0, excess)) {
      await this.closeCopy(
        topic,
        `Copy asleep: this chat already had ${this.liveCopiesPerChat} live side copies. Your talk is kept; the next question makes a fresh copy.`,
      );
    }
  }

  /** "Send to chat": a short note for the chat's message box. */
  async summary(topicId: string): Promise<string> {
    const topic = this.requireTopic(topicId);
    if (this.busy.has(topic.id)) {
      throw new Error("This side topic is still answering. Wait for that answer first.");
    }
    const prefix = `From “${topic.title}”: `;
    const askerId = ASKER_PREFIX + topic.id;
    if (this.threads.openThreadId(askerId, topic.agentId) !== null) {
      this.busy.add(topic.id);
      try {
        const result = await this.threads.ask({
          agentId: topic.agentId,
          askerId,
          question: SUMMARY_PROMPT,
        });
        return prefix + result.answer.trim();
      } finally {
        this.busy.delete(topic.id);
      }
    }
    // No live copy: a fresh one would cost a whole first question, so the note is the last answer.
    const lastAnswer = topic.entries.findLast((e) => e.kind === "answer");
    if (!lastAnswer) throw new Error("This side topic has no answer to send yet.");
    const firstParagraph = lastAnswer.text.split(/\n\s*\n/)[0]?.trim() ?? "";
    const text =
      firstParagraph.length > LOCAL_SUMMARY_LIMIT
        ? `${firstParagraph.slice(0, LOCAL_SUMMARY_LIMIT - 1).trimEnd()}…`
        : firstParagraph;
    return prefix + text;
  }

  /** "Make it a chat": a new chat with the agent's memory and the side talk; the topic closes. */
  async makeChat(topicId: string): Promise<{ topic: SideTopic; agentId: string }> {
    const topic = this.requireTopic(topicId);
    this.assertOpen(topic);
    if (this.busy.has(topic.id)) {
      throw new Error("This side topic is still answering. Wait for that answer first.");
    }
    if (!topic.entries.some((e) => e.kind === "question")) {
      throw new Error("Ask something in this side topic first.");
    }
    this.busy.add(topic.id);
    let agentId: string;
    try {
      agentId = await this.makeChatFn({
        sourceAgentId: topic.agentId,
        topicTitle: topic.title,
        talk: formatTalk(topic.entries, HANDOVER_CHAR_LIMIT),
      });
      await this.closeCopy(topic, null);
    } finally {
      this.busy.delete(topic.id);
    }
    const current = this.requireTopic(topicId);
    const now = new Date().toISOString();
    const next: SideTopic = {
      ...current,
      status: "moved",
      copy: "asleep",
      movedToAgentId: agentId,
      entries: [...current.entries, entry("notice", "Moved to its own chat.", now)],
      updatedAt: now,
    };
    await this.save(next);
    return { topic: next, agentId };
  }

  async markSeen(topicId: string): Promise<SideTopic> {
    const topic = this.requireTopic(topicId);
    if (!topic.unread) return topic;
    const next = { ...topic, unread: false };
    await this.save(next);
    return next;
  }

  /** The ✕ on a tab: the copy closes and the topic is deleted. */
  async close(topicId: string): Promise<void> {
    const topic = this.requireTopic(topicId);
    this.topics.delete(topicId);
    this.lastAskedAt.delete(topicId);
    this.emit({ kind: "remove", topicId });
    await this.persist();
    await this.closeCopy(topic, null);
  }

  private async closeCopy(topic: SideTopic, notice: string | null): Promise<void> {
    const askerId = ASKER_PREFIX + topic.id;
    const threadId = this.threads.openThreadId(askerId, topic.agentId);
    if (!threadId) return;
    this.expectedCloses.set(threadId, notice);
    await this.threads.close({ agentId: topic.agentId, askerId, threadId });
  }

  private handleCopyClosed(event: AskThreadClosedEvent): void {
    if (event.copyId) {
      for (const listener of this.copyClosedListeners) listener(event.copyId);
    }
    if (this.stopping || !event.askerId?.startsWith(ASKER_PREFIX)) return;
    const topic = this.topics.get(event.askerId.slice(ASKER_PREFIX.length));
    const expected = this.expectedCloses.has(event.threadId);
    const notice = expected
      ? (this.expectedCloses.get(event.threadId) ?? null)
      : closeNotice(event.reason);
    this.expectedCloses.delete(event.threadId);
    if (!topic) return;
    const now = new Date().toISOString();
    const next: SideTopic = {
      ...topic,
      copy: "asleep",
      entries: notice ? [...topic.entries, entry("notice", notice, now)] : topic.entries,
      updatedAt: notice ? now : topic.updatedAt,
    };
    void this.save(next);
  }

  /** The chat finished a turn: every live copy of it is one more turn behind. */
  private handleAgentEvent(event: AgentManagerEvent): void {
    if (event.type !== "agent_stream" || event.event.type !== "turn_completed") return;
    for (const topic of this.topics.values()) {
      if (topic.agentId !== event.agentId || topic.copy !== "live") continue;
      void this.save({ ...topic, sourceTurnsSince: topic.sourceTurnsSince + 1 });
    }
  }

  private requireTopic(topicId: string): SideTopic {
    const topic = this.topics.get(topicId);
    if (!topic) throw new Error("That side topic is closed.");
    return topic;
  }

  private assertOpen(topic: SideTopic): void {
    if (topic.status === "moved") throw new Error("This side topic moved to its own chat.");
  }

  private async save(topic: SideTopic): Promise<void> {
    // A topic closed meanwhile stays closed.
    if (!this.topics.has(topic.id)) return;
    this.topics.set(topic.id, topic);
    this.emit({ kind: "upsert", topic });
    await this.persist();
  }

  private emit(change: SideTopicChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change);
      } catch (error) {
        this.logger.warn({ err: error }, "side_topics.listener_failed");
      }
    }
  }

  private persist(): Promise<void> {
    const topics = this.list();
    this.writeChain = this.writeChain
      .then(() => writeFileAtomic(this.filePath, `${JSON.stringify({ topics })}\n`))
      .catch((error: unknown) => {
        this.logger.warn({ err: error }, "side_topics.persist_failed");
      });
    return this.writeChain;
  }

  private async load(): Promise<SideTopic[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      this.logger.warn({ err: error }, "side_topics.load_failed");
      return [];
    }
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.logger.warn({ filePath: this.filePath }, "side_topics.file_unreadable");
      return [];
    }
    const file = SideTopicsFileSchema.safeParse(json);
    if (!file.success) return [];
    return file.data.topics.flatMap((value) => {
      const parsed = SideTopicSchema.safeParse(value);
      if (parsed.success) return [parsed.data];
      this.logger.warn({ issues: parsed.error.issues }, "side_topics.topic_invalid");
      return [];
    });
  }
}

function entry(kind: SideTopicEntry["kind"], text: string, at: string): SideTopicEntry {
  return { id: randomUUID().slice(0, 8), kind, text, at };
}
