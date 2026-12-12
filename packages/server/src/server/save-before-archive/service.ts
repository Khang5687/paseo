import type { Logger } from "pino";
import type { WorkspaceArchiveSave, WorkspaceOpenWorkChat } from "@getpaseo/protocol/messages";
import { openWork, retireBlock } from "./open-work.js";

/** How long the host waits for every chat's RETIRE reply before it calls the save failed. */
export const SAVE_TIMEOUT_MS = 10 * 60_000;

export interface SaveChatRef {
  agentId: string;
  title: string | null;
}

export interface SaveChat extends SaveChatRef {
  /** Its subagents in the same workspace, named in the save prompt. */
  subagents: SaveChatRef[];
}

export interface SaveBeforeArchiveDeps {
  /** The workspace's chats that are not subagents of another chat in it. */
  listChats: (workspaceId: string) => Promise<SaveChat[]>;
  /** The chat's newest reply, or null when a message of the owner's came after it. */
  readReply: (agentId: string) => Promise<string | null>;
  /** Queues the prompt; resolves once the chat took it. */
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

function shortId(agentId: string): string {
  return agentId.slice(0, 8);
}

function chatName(chat: SaveChatRef): string {
  return chat.title?.trim() || shortId(chat.agentId);
}

// The reply's own marks make no sense in a dialog list.
function displayItem(item: string): string {
  return item
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The chat-retire skill's save prompt (agent-home skills/chat-retire, "Send as is"), with its
 * brackets filled by the host.
 */
export function buildSavePrompt(chat: SaveChat): string {
  const subagents =
    chat.subagents.length > 0
      ? chat.subagents
          .map((subagent) => `${shortId(subagent.agentId)} ${chatName(subagent)}`)
          .join(", ")
      : "none";
  return [
    "Chat retire (a job from the owner: he pressed Save, then archive in Paseo; do it now, then reply with only your ✅/✖️ question lines, if any, and the block below).",
    "This chat is about to be archived. Before that, save what only this chat knows:",
    '1. Every answer the owner gave here that is not in a decisions file yet: `agent-home decisions set <file> <slug> "<text>" --source owner --said "<his exact words>"` (the quote check reads this chat, so only this chat can save them).',
    "2. Lessons and facts worth keeping: `agent-home memory add` (or the project's docs, or AGENTS.md if the repo says so).",
    "3. Open work: write each item where its owner will see it: a Home card (`agent-home task`, see the home-tasks skill), the brief, or a decisions line. Name where below.",
    "4. Uncommitted files and worktrees: commit your finished work per the repo's rules; name the rest.",
    "5. Your open questions to the owner (`agent-home q open --all`, lines naming this chat's short id): for each, in this reply put a line at the start `✅ Qn: answered, <his exact words>` when he answered it, `✖️ Qn: dropped, <why>` when it no longer matters; one he still must answer goes under Open with its number.",
    `6. Your open subagents: ${subagents}. For each say keep (why) or done.`,
    "Reply exactly:",
    "RETIRE <your short id>",
    "Saved: <where, or none>",
    "Open: none | <what, who, written in which file or card>",
    "Files: clean | <path: state, who finishes it>",
    "Questions: none | <Qn ✅ | Qn ✖️ | Qn still open>",
    "Subagents: none | <short id: keep why | done>",
    "Sure: yes | no, <why>",
  ].join("\n");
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

/**
 * Save before archive (docs/save-before-archive.md). The host, not the app, sends each chat with
 * open work the save prompt, waits for its RETIRE reply, and archives the workspace only when every
 * chat answered `Sure: yes`. Anything else keeps the workspace and marks it failed with the reason.
 * The state lives in memory: a host restart drops a running save and its mark.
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

  /** The chats of a workspace whose newest reply still lists open work. */
  async openWork(workspaceId: string): Promise<WorkspaceOpenWorkChat[]> {
    const chats = await this.deps.listChats(workspaceId);
    const open = await Promise.all(
      chats.map(async (chat) => {
        const reply = await this.deps.readReply(chat.agentId);
        const items = reply ? replyOpenWork(reply) : [];
        return items.length > 0 ? { agentId: chat.agentId, title: chat.title, items } : null;
      }),
    );
    return open.filter((chat): chat is WorkspaceOpenWorkChat => chat !== null);
  }

  /** Starts the save of each workspace; one already saving keeps its run. */
  async start(workspaceIds: readonly string[]): Promise<string[]> {
    const started = [...new Set(workspaceIds)];
    const fresh = started.filter((id) => this.states.get(id)?.status !== "saving");
    const startedAt = this.now().toISOString();
    for (const workspaceId of fresh) {
      this.states.set(workspaceId, { status: "saving", startedAt, reason: null });
    }
    await this.deps.publish(fresh);
    for (const workspaceId of fresh) {
      void this.run(workspaceId, startedAt);
    }
    return started;
  }

  private async run(workspaceId: string, startedAt: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
    try {
      const chats = await this.deps.listChats(workspaceId);
      const replies = await Promise.all(chats.map((chat) => this.deps.readReply(chat.agentId)));
      const open = chats.filter((_, index) => {
        const reply = replies[index];
        return reply ? replyOpenWork(reply).length > 0 : false;
      });
      const failures = await Promise.all(
        open.map((chat) => this.saveChat(chat, controller.signal)),
      );
      const reasons = failures.filter((reason): reason is string => reason !== null);
      if (reasons.length > 0) {
        this.fail(workspaceId, startedAt, reasons.join("; "));
        return;
      }
      await this.deps.archive(workspaceId);
      this.states.delete(workspaceId);
    } catch (error) {
      this.fail(workspaceId, startedAt, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }

  private async saveChat(chat: SaveChat, signal: AbortSignal): Promise<string | null> {
    const name = chatName(chat);
    try {
      await abortable(this.deps.sendPrompt(chat.agentId, buildSavePrompt(chat)), signal);
      const end = await this.deps.waitForTurnEnd(chat.agentId, signal);
      if (end === "permission") return `${name} waits on a permission box`;
      if (end === "error") return `${name} stopped with an error`;
      const reply = await this.deps.readReply(chat.agentId);
      const retire = reply ? retireBlock(reply) : null;
      if (!retire) return `${name} replied without RETIRE`;
      if (!retire.sure) return `${name} says Sure: ${retire.sureLine ?? "missing"}`;
      return null;
    } catch (error) {
      if (signal.aborted) {
        return `${name} sent no RETIRE in ${Math.round(this.timeoutMs / 60_000)} minutes`;
      }
      return `${name}: ${error instanceof Error ? error.message : String(error)}`;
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
