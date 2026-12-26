import type { Logger } from "pino";
import type { WorkspaceArchiveSave, WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { openWork, retireBlock } from "@getpaseo/protocol/reply-sections";
import {
  MAX_FALLBACKS,
  blockFor,
  blockProblem,
  buildFallbackPrompt,
  buildReaderPrompt,
  parseRetireCheck,
  retireBlocks,
  shortId,
  withoutWorkspaceSubagents,
  type ReaderChat,
} from "./retire.js";

/** How long one Save press may take, checks, reader and fallback wakes together. */
export const SAVE_TIMEOUT_MS = 10 * 60_000;

export interface WorkspaceChat {
  agentId: string;
  title: string | null;
  /** Its parent chat when that chat is in the same workspace, else null. */
  parentId: string | null;
  cwd: string;
}

export interface SaveBeforeArchiveDeps {
  /** The workspace's chats that are not archived, subagents included. */
  listChats: (workspaceId: string) => Promise<WorkspaceChat[]>;
  /** The chat's newest reply, or null when a message of the owner's came after it. */
  readReply: (agentId: string) => Promise<string | null>;
  /** `agent-home retire check <id>`: the line it prints. No model runs. */
  retireCheck: (agentId: string, signal: AbortSignal) => Promise<string>;
  /** Runs the one hidden reader agent on the prompt and archives it; returns all the text it wrote. */
  runReader: (input: { prompt: string; cwd: string }, signal: AbortSignal) => Promise<string>;
  /** Switches the chat to the cheap model; returns the undo, or null when its provider has none. */
  useCheapModel: (agentId: string) => Promise<(() => Promise<void>) | null>;
  /** Queues the prompt; resolves once the chat took it. Only the no-transcript fallback wakes a chat. */
  sendPrompt: (agentId: string, text: string) => Promise<void>;
  /** Resolves when the chat's turn ends. */
  waitForTurnEnd: (
    agentId: string,
    signal: AbortSignal,
  ) => Promise<"idle" | "error" | "permission">;
  /** Archives the workspace the way the app's Archive does, keeping a dirty worktree on disk. */
  archive: (workspaceId: string) => Promise<void>;
  /** Sends the workspaces' descriptors to every client. */
  publish: (workspaceIds: string[]) => Promise<void>;
  logger: Logger;
  timeoutMs?: number;
  now?: () => Date;
}

function chatName(chat: Pick<WorkspaceChat, "agentId" | "title">): string {
  return chat.title?.trim() || shortId(chat.agentId);
}

// The reply's own marks make no sense in a dialog list.
function displayItem(item: string): string {
  return item
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a reply leaves open: its Left to do lines, or a RETIRE block that is not sure. */
export function replyOpenWork(reply: string): string[] {
  const retire = retireBlock(reply);
  if (retire?.sure) return [];
  const items = openWork(reply).map(displayItem).filter(Boolean);
  if (items.length === 0 && retire) return [`RETIRE says Sure: ${retire.sureLine ?? "missing"}`];
  return items;
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One workspace of a Save press after its checks. */
interface Plan {
  workspaceId: string;
  /** Why it cannot archive, whatever the reader says. */
  reasons: string[];
  /** Chats the checks could not clear, for the reader. */
  reader: ReaderChat[];
  /** Chats with no transcript, for the fallback wake. */
  fallbacks: FallbackChat[];
  /** The folder of its first reader chat. */
  cwd: string | null;
}

interface FallbackChat {
  chat: WorkspaceChat;
  name: string;
  subagents: WorkspaceChat[];
}

/** Children before parents, as the chat-retire skill orders its checks. */
function leafFirst(chats: readonly WorkspaceChat[]): WorkspaceChat[] {
  const byId = new Map(chats.map((chat) => [chat.agentId, chat]));
  const depth = (chat: WorkspaceChat): number => {
    let level = 0;
    const seen = new Set<string>();
    for (let parent = chat.parentId; parent && !seen.has(parent); level++) {
      seen.add(parent);
      parent = byId.get(parent)?.parentId ?? null;
    }
    return level;
  };
  return chats
    .map((chat) => ({ chat, level: depth(chat) }))
    .sort((a, b) => b.level - a.level)
    .map(({ chat }) => chat);
}

/**
 * Save before archive (docs/save-before-archive.md), the chat-retire skill's way: no chat is woken
 * to save itself (owner Q307). Each chat of the pressed workspaces gets `agent-home retire check`,
 * children first; the chats it cannot clear go to ONE hidden reader for the whole press, and a chat
 * with no transcript gets the skill's fallback wake on the cheap model (at most 3 per press). A
 * workspace archives only when every chat in it is sure; anything else keeps it and marks it failed
 * with the reason. The state lives in memory: a host restart drops a running save and its mark.
 */
export class SaveBeforeArchive {
  private readonly states = new Map<string, WorkspaceArchiveSave>();
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(private readonly deps: SaveBeforeArchiveDeps) {
    this.timeoutMs = deps.timeoutMs ?? SAVE_TIMEOUT_MS;
    this.now = deps.now ?? (() => new Date());
  }

  state(workspaceId: string): WorkspaceArchiveSave | null {
    return this.states.get(workspaceId) ?? null;
  }

  /** Drops a failed mark once the workspace is archived another way ("Archive now"). */
  clear(workspaceId: string): void {
    if (this.states.get(workspaceId)?.status === "failed") this.states.delete(workspaceId);
  }

  /** The top chats of a workspace whose newest reply still lists open work. */
  async openWork(workspaceId: string): Promise<WorkspaceOpenWorkChat[]> {
    const chats = (await this.deps.listChats(workspaceId)).filter((chat) => !chat.parentId);
    const open = await Promise.all(
      chats.map(async (chat) => {
        const reply = await this.deps.readReply(chat.agentId);
        const items = reply ? replyOpenWork(reply) : [];
        return items.length > 0 ? { agentId: chat.agentId, title: chat.title, items } : null;
      }),
    );
    return open.filter((chat): chat is WorkspaceOpenWorkChat => chat !== null);
  }

  /** Starts one save for the pressed workspaces; one already saving keeps its run. */
  async start(workspaceIds: readonly string[]): Promise<string[]> {
    const started = [...new Set(workspaceIds)];
    const fresh = started.filter((id) => this.states.get(id)?.status !== "saving");
    const startedAt = this.now().toISOString();
    for (const workspaceId of fresh) {
      this.states.set(workspaceId, { status: "saving", startedAt, reason: null });
    }
    await this.deps.publish(fresh);
    if (fresh.length > 0) void this.run(fresh, startedAt);
    return started;
  }

  private async run(workspaceIds: string[], startedAt: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
    const minutes = Math.round(this.timeoutMs / 60_000);
    try {
      const plans: Plan[] = [];
      let fallbacksLeft = MAX_FALLBACKS;
      for (const workspaceId of workspaceIds) {
        const plan = await this.check(workspaceId, fallbacksLeft, controller.signal, minutes);
        // A workspace that cannot archive anyway costs no reader and wakes no chat.
        if (plan.reasons.length > 0) plan.reader = plan.fallbacks = [];
        fallbacksLeft -= plan.fallbacks.length;
        plans.push(plan);
      }

      const readerChats = plans.flatMap((plan) => plan.reader);
      const readerCwd = plans.find((plan) => plan.reader.length > 0)?.cwd ?? null;
      const problems = new Map<string, string | null>();
      await Promise.all([
        readerChats.length > 0 && readerCwd !== null
          ? this.read(readerChats, readerCwd, controller.signal, minutes, problems)
          : null,
        ...plans
          .flatMap((plan) => plan.fallbacks)
          .map(async (fallback) => {
            problems.set(
              fallback.chat.agentId,
              await this.fallback(fallback, controller.signal, minutes),
            );
          }),
      ]);
      for (const plan of plans) {
        const reasons = [
          ...plan.reasons,
          ...[...plan.reader, ...plan.fallbacks.map((fallback) => fallback.chat)]
            .map((chat) => problems.get(chat.agentId))
            .filter((reason): reason is string => typeof reason === "string"),
        ];
        if (reasons.length > 0) {
          this.fail(plan.workspaceId, startedAt, reasons.join("; "));
          continue;
        }
        try {
          await this.deps.archive(plan.workspaceId);
          this.states.delete(plan.workspaceId);
        } catch (error) {
          this.fail(plan.workspaceId, startedAt, message(error));
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** `agent-home retire check` on each chat of the workspace, children first. */
  private async check(
    workspaceId: string,
    fallbacksLeft: number,
    signal: AbortSignal,
    minutes: number,
  ): Promise<Plan> {
    const plan: Plan = { workspaceId, reasons: [], reader: [], fallbacks: [], cwd: null };
    try {
      const chats = await this.deps.listChats(workspaceId);
      for (const chat of leafFirst(chats)) {
        const name = chatName(chat);
        const verdict = parseRetireCheck(
          await abortable(this.deps.retireCheck(chat.agentId, signal), signal),
        );
        if (verdict.kind === "sure") continue;
        const subagents = chats.filter((child) => child.parentId === chat.agentId);
        if (verdict.kind === "no-transcript") {
          if (plan.fallbacks.length < fallbacksLeft) {
            plan.fallbacks.push({ chat, name, subagents });
          } else {
            plan.reasons.push(
              `${name} has no transcript Paseo can read (${verdict.why}), and one save wakes at most ${MAX_FALLBACKS} such chats`,
            );
          }
          continue;
        }
        const why = withoutWorkspaceSubagents(verdict.why, subagents.length);
        if (why === null) continue;
        plan.reader.push({
          agentId: chat.agentId,
          name,
          why,
          subagentsInWorkspace: subagents.length,
        });
        plan.cwd ??= chat.cwd;
      }
    } catch (error) {
      plan.reasons.push(
        signal.aborted ? `the checks did not finish in ${minutes} minutes` : message(error),
      );
    }
    return plan;
  }

  /** The one reader for every chat of the press the checks could not clear. */
  private async read(
    chats: ReaderChat[],
    cwd: string,
    signal: AbortSignal,
    minutes: number,
    problems: Map<string, string | null>,
  ): Promise<void> {
    let text: string;
    try {
      text = await abortable(
        this.deps.runReader({ prompt: buildReaderPrompt(chats), cwd }, signal),
        signal,
      );
    } catch (error) {
      const why = signal.aborted
        ? `the reader did not finish in ${minutes} minutes`
        : `the reader stopped: ${message(error)}`;
      for (const chat of chats) problems.set(chat.agentId, `${chat.name}: ${why}`);
      return;
    }
    this.deps.logger.info({ chats: chats.length, text }, "save_before_archive.reader_done");
    const blocks = retireBlocks(text);
    for (const chat of chats) {
      const block = blockFor(blocks, chat.agentId);
      const problem = block ? blockProblem(block) : "the reader gave it no RETIRE block";
      problems.set(chat.agentId, problem ? `${chat.name} ${problem}` : null);
    }
  }

  /** The skill's fallback: wake a chat with no transcript once, on the cheap model. */
  private async fallback(
    { chat, name, subagents }: FallbackChat,
    signal: AbortSignal,
    minutes: number,
  ): Promise<string | null> {
    let restore: (() => Promise<void>) | null = null;
    try {
      restore = await this.deps.useCheapModel(chat.agentId);
      if (!restore) {
        return `${name} has no transcript Paseo can read, and its provider has no cheap model to wake it on`;
      }
      const prompt = buildFallbackPrompt(
        subagents.map((subagent) => ({ agentId: subagent.agentId, name: chatName(subagent) })),
      );
      await abortable(this.deps.sendPrompt(chat.agentId, prompt), signal);
      const end = await this.deps.waitForTurnEnd(chat.agentId, signal);
      if (end === "permission") return `${name} waits on a permission box`;
      if (end === "error") return `${name} stopped with an error`;
      const reply = await this.deps.readReply(chat.agentId);
      const block = reply ? blockFor(retireBlocks(reply), chat.agentId) : null;
      if (!block) return `${name} replied without RETIRE`;
      const problem = blockProblem(block);
      return problem ? `${name} ${problem}` : null;
    } catch (error) {
      if (signal.aborted) return `${name} sent no RETIRE in ${minutes} minutes`;
      return `${name}: ${message(error)}`;
    } finally {
      await restore?.().catch((error: unknown) => {
        this.deps.logger.warn(
          { err: error, agentId: chat.agentId },
          "save_before_archive.model_restore_failed",
        );
      });
    }
  }

  private fail(workspaceId: string, startedAt: string, reason: string): void {
    this.deps.logger.warn({ workspaceId, reason }, "save_before_archive.failed");
    this.states.set(workspaceId, { status: "failed", startedAt, reason });
    void this.deps.publish([workspaceId]).catch((error: unknown) => {
      this.deps.logger.warn({ err: error, workspaceId }, "save_before_archive.publish_failed");
    });
  }
}
