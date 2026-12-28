import type { Logger } from "pino";
import type {
  WorkspaceArchiveHandoverChoice,
  WorkspaceArchiveSave,
  WorkspaceOpenWorkChat,
} from "@getpaseo/protocol/messages";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import { openWork, retireBlock } from "@getpaseo/protocol/reply-sections";
import type { HandoverCheck, HandoverCli } from "./agent-home.js";
import { HandoverRunner, type HandoverRecord, type HandoverStore } from "./handover.js";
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
  /** Labelled `role=main`: it owns a topic, so another chat takes over its open work. */
  main: boolean;
  cwd: string;
}

/** What decides whether a chat may take over, wherever it lives on this host. */
export interface TakerChat extends Pick<WorkspaceChat, "agentId" | "title"> {
  workspaceId: string | null;
  /** Its parent chat, in any workspace. */
  parentId: string | null;
  role: string | null;
  /** On hold or paused (docs/pause.md). */
  onHold: boolean;
  /** Hidden from agents (docs/hidden-chats.md): agent-home cannot see it. */
  hidden: boolean;
  archived: boolean;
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
  /** `agent-home handover`, which moves a main agent's open work to another chat. */
  handover: HandoverCli;
  handoverStore: HandoverStore;
  /** The chats not archived, in any workspace, whose parent is this chat. */
  listSubagents: (agentId: string) => Promise<Array<Pick<WorkspaceChat, "agentId" | "title">>>;
  /** Any chat of this host, archived ones too; null for an id it does not know. */
  findChat: (agentId: string) => Promise<TakerChat | null>;
  /** Resumes a chat that is on hold or paused, and what its hold took along. */
  endHold: (agentId: string) => Promise<void>;
  /** Archives one chat and leaves its workspace. */
  archiveChat: (agentId: string) => Promise<void>;
  /** An archive of the workspace is running, whoever started it. */
  isArchiving: (workspaceId: string) => boolean;
  /** Archives the workspace the way the app's Archive does, keeping a dirty worktree on disk. */
  archive: (workspaceId: string) => Promise<void>;
  /** Sends the workspaces' descriptors to every client. */
  publish: (workspaceIds: string[]) => Promise<void>;
  logger: Logger;
  timeoutMs?: number;
  handoverPollMs?: number;
  handoverTimeoutMs?: number;
  now?: () => Date;
}

function chatName(chat: Pick<WorkspaceChat, "agentId" | "title">): string {
  return chat.title?.trim() || shortId(chat.agentId);
}

/**
 * Why agent-home would not let the chat take over, or null. Read it before anything is saved or
 * woken: agent-home itself only says no once the handover starts. A chat with no role may; the
 * handover makes it a main agent.
 */
function takerProblem(chat: TakerChat): string | null {
  if (chat.archived) return "is archived";
  if (chat.parentId) return "is a subagent, so its work belongs to its parent";
  if (chat.role === "incoming") return "is taking over another chat right now";
  if (chat.role && chat.role !== "main" && chat.role !== "manager") {
    return `has the role "${chat.role}"`;
  }
  if (chat.hidden) return "is hidden from agents";
  return chat.onHold ? "is on hold" : null;
}

// The reply's own marks make no sense in a dialog list.
function displayItem(item: string): string {
  return item
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** agent-home starts a subagent or timer with its id, which tells the owner nothing. */
function handoverItem({ kind, text }: HandoverCheck["items"][number]): string {
  const named = text.replace(/^[0-9a-f]{8}(-[0-9a-f-]+)? /, "");
  if (kind === "subagent" && named !== text) return displayItem(`Subagent ${named}`);
  if (kind === "timer" && named !== text) return displayItem(`Timer ${named}`);
  return displayItem(text);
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

/** The chats named by `rootIds` and every chat of the list below them. */
function withDescendants(
  chats: readonly WorkspaceChat[],
  rootIds: readonly string[],
): ReadonlySet<string> {
  const ids = new Set(rootIds);
  for (const chat of leafFirst(chats).toReversed()) {
    if (chat.parentId && ids.has(chat.parentId)) ids.add(chat.agentId);
  }
  return ids;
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
  /** The chats these checks covered. */
  checked: string[];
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
 *
 * A main agent with open work is handed over instead (owner Q450): once the workspace's other chats
 * are saved, agent-home moves its work to another chat, and only its `done` lets the archive go on.
 * Those records are on disk, so a restarted host goes on with them.
 */
export class SaveBeforeArchive {
  private readonly states = new Map<string, WorkspaceArchiveSave>();
  private readonly timeoutMs: number;
  private readonly now: () => Date;
  private readonly handovers: HandoverRunner;
  /** Handed-over workspaces that stay until their last chat closes. */
  private readonly kept = new Set<string>();

  constructor(private readonly deps: SaveBeforeArchiveDeps) {
    this.timeoutMs = deps.timeoutMs ?? SAVE_TIMEOUT_MS;
    this.now = deps.now ?? (() => new Date());
    this.handovers = new HandoverRunner({
      cli: deps.handover,
      endHold: deps.endHold,
      store: deps.handoverStore,
      logger: deps.logger,
      pollMs: deps.handoverPollMs,
      timeoutMs: deps.handoverTimeoutMs,
    });
  }

  state(workspaceId: string): WorkspaceArchiveSave | null {
    return this.states.get(workspaceId) ?? null;
  }

  /** Drops a failed mark once the workspace is archived another way ("Archive now"). */
  clear(workspaceId: string): void {
    if (this.states.get(workspaceId)?.status !== "failed") return;
    this.states.delete(workspaceId);
    this.kept.delete(workspaceId);
    void this.handovers.remove(workspaceId);
  }

  /**
   * The top chats of a workspace that leave work open: what the newest reply lists, or for a main
   * agent what `agent-home handover check` finds, with who could take it over. `archiving` is every
   * workspace of the press: a chat in one of them cannot take over.
   */
  async openWork(
    workspaceId: string,
    archiving: readonly string[] = [workspaceId],
  ): Promise<WorkspaceOpenWorkChat[]> {
    const chats = (await this.deps.listChats(workspaceId)).filter((chat) => !chat.parentId);
    const open = await Promise.all(chats.map((chat) => this.chatOpenWork(chat, archiving)));
    return open.filter((chat) => chat !== null);
  }

  private async chatOpenWork(
    chat: WorkspaceChat,
    archiving: readonly string[],
  ): Promise<WorkspaceOpenWorkChat | null> {
    const { agentId, title } = chat;
    const reply = await this.deps.readReply(agentId);
    const items = reply ? replyOpenWork(reply) : [];
    if (chat.main) {
      const onHold = (await this.deps.findChat(agentId))?.onHold ? { onHold: true } : {};
      let check: HandoverCheck | null;
      try {
        check = await this.deps.handover.check(agentId);
      } catch (error) {
        this.deps.logger.warn({ err: error, agentId }, "archive_handover.check_failed");
        return {
          agentId,
          title,
          items,
          handover: { suggest: [], error: getErrorMessage(error), ...onHold },
        };
      }
      if (check?.open) {
        const found = check.items.map(handoverItem).filter(Boolean);
        const takers = await Promise.all(check.suggest.map(({ id }) => this.deps.findChat(id)));
        return {
          agentId,
          title,
          items: found.length > 0 ? found : items,
          handover: {
            suggest: check.suggest.filter((_, i) => {
              const taker = takers[i];
              return taker && !this.isLeaving(taker, archiving) && !takerProblem(taker);
            }),
            error: null,
            ...onHold,
          },
        };
      }
    }
    return items.length > 0 ? { agentId, title, items } : null;
  }

  /** Archived by the press that covers `archiving`, or by any archive that still runs. */
  private isLeaving({ workspaceId }: TakerChat, archiving: readonly string[]): boolean {
    if (workspaceId === null) return false;
    return (
      archiving.includes(workspaceId) ||
      this.states.get(workspaceId)?.status === "saving" ||
      this.deps.isArchiving(workspaceId)
    );
  }

  /**
   * Starts one save for the pressed workspaces; one already saving keeps its run. The chats in
   * `handovers` are handed over to the chat each names instead of saved.
   */
  async start(
    workspaceIds: readonly string[],
    handovers: readonly WorkspaceArchiveHandoverChoice[] = [],
  ): Promise<string[]> {
    const started = [...new Set(workspaceIds)];
    const startedAt = this.now().toISOString();
    const records =
      handovers.length > 0
        ? await this.createHandoverRecords(started, handovers, startedAt)
        : new Map<string, HandoverRecord>();
    const fresh = started.filter((id) => this.states.get(id)?.status !== "saving");
    for (const workspaceId of fresh) {
      if (this.kept.delete(workspaceId)) void this.handovers.remove(workspaceId);
      this.states.set(workspaceId, {
        status: "saving",
        startedAt,
        reason: null,
        ...(records.has(workspaceId) ? { handover: { done: false } } : {}),
      });
    }
    const freshRecords = fresh.flatMap((id) => records.get(id) ?? []);
    if (freshRecords.length > 0) {
      try {
        await this.handovers.put(freshRecords);
      } catch (error) {
        for (const workspaceId of fresh) this.states.delete(workspaceId);
        throw error;
      }
    }
    await this.deps.publish(fresh);
    if (fresh.length > 0) void this.run(fresh, startedAt, records);
    return started;
  }

  /** Goes on with the handovers a daemon restart cut off. Call once, before clients connect. */
  async resume(): Promise<void> {
    let records: HandoverRecord[];
    try {
      records = await this.handovers.load();
    } catch (error) {
      this.deps.logger.error({ err: error }, "archive_handover.load_failed");
      return;
    }
    for (const record of records) {
      const { workspaceId, startedAt, keptReason } = record;
      const live = new Set((await this.deps.listChats(workspaceId)).map((chat) => chat.agentId));
      if (keptReason !== null && live.size > 0) {
        this.kept.add(workspaceId);
        this.mark(workspaceId, startedAt, keptReason, { done: true });
      } else if (record.handovers.some((handover) => live.has(handover.agentId))) {
        this.states.set(workspaceId, {
          status: "saving",
          startedAt,
          reason: null,
          handover: { done: false },
        });
        void this.handOver(record, true);
      } else {
        // Archived another way before the restart.
        await this.handovers.remove(workspaceId);
      }
    }
  }

  /** A chat closed. The last one of a handed-over workspace that stayed for it takes it along. */
  async chatArchived(workspaceId: string): Promise<void> {
    if (!this.kept.has(workspaceId)) return;
    const chats = await this.deps.listChats(workspaceId);
    // Archive now closes the chats too, and Undo must not meet a second archive.
    if (chats.length > 0 || this.deps.isArchiving(workspaceId)) return;
    // Two chats that close together both get here; the first takes the mark.
    if (!this.kept.delete(workspaceId)) return;
    const startedAt = this.states.get(workspaceId)?.startedAt ?? this.now().toISOString();
    await this.archive(workspaceId, startedAt, { done: true });
  }

  /** What each pressed workspace hands over, by workspace. */
  private async createHandoverRecords(
    workspaceIds: readonly string[],
    handovers: readonly WorkspaceArchiveHandoverChoice[],
    startedAt: string,
  ): Promise<Map<string, HandoverRecord>> {
    for (const { to } of handovers) {
      if (to === "fresh") continue;
      const taker = await this.deps.findChat(to);
      if (!taker) throw new Error(`This host has no chat ${shortId(to)} to take over`);
      const problem = this.isLeaving(taker, workspaceIds)
        ? "is being archived too"
        : takerProblem(taker);
      if (problem) throw new Error(`${chatName(taker)} ${problem}, so it cannot take over`);
    }
    const records = new Map<string, HandoverRecord>();
    for (const workspaceId of workspaceIds) {
      const chats = await this.deps.listChats(workspaceId);
      const own = chats.flatMap((chat) => {
        const choice = handovers.find(({ agentId }) => agentId === chat.agentId);
        return choice && !chat.parentId
          ? [{ agentId: chat.agentId, name: chatName(chat), to: choice.to, started: false }]
          : [];
      });
      if (own.length > 0) {
        records.set(workspaceId, {
          workspaceId,
          startedAt,
          handovers: own,
          saved: [],
          keptReason: null,
        });
      }
    }
    return records;
  }

  private async run(
    workspaceIds: string[],
    startedAt: string,
    handovers: ReadonlyMap<string, HandoverRecord>,
  ): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
    const minutes = Math.round(this.timeoutMs / 60_000);
    try {
      const plans: Plan[] = [];
      let fallbacksLeft = MAX_FALLBACKS;
      for (const workspaceId of workspaceIds) {
        const plan = await this.check(
          workspaceId,
          handovers.get(workspaceId)?.handovers.map((handover) => handover.agentId) ?? [],
          fallbacksLeft,
          controller.signal,
          minutes,
        );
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
        const { workspaceId } = plan;
        const handover = handovers.get(workspaceId);
        const reasons = [
          ...plan.reasons,
          ...[...plan.reader, ...plan.fallbacks.map((fallback) => fallback.chat)]
            .map((chat) => problems.get(chat.agentId))
            .filter((reason): reason is string => typeof reason === "string"),
        ];
        if (reasons.length > 0) {
          this.fail(workspaceId, startedAt, reasons.join("; "), handover && { done: false });
        } else if (handover) {
          handover.saved = plan.checked;
          // Handovers take minutes, one behind the other; the plain archives do not wait for them.
          void this.handOver(handover, false);
        } else {
          await this.archive(workspaceId, startedAt);
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Hands over the workspace's main agents, then closes what nobody works in any more. */
  private async handOver(record: HandoverRecord, resumed: boolean): Promise<void> {
    const { workspaceId, startedAt } = record;
    let done = false;
    try {
      const problem = await this.handovers.run(record, resumed);
      if (problem) {
        this.fail(workspaceId, startedAt, problem, { done });
        return;
      }
      // Paseo archives a chat's children with it, so work that still hangs on it would die.
      const handedOver = record.handovers.map((handover) => handover.agentId);
      const subagents = await Promise.all(handedOver.map((id) => this.deps.listSubagents(id)));
      const attached = subagents.flat();
      if (attached.length > 0) {
        const names = attached.map(chatName).join(", ");
        this.fail(workspaceId, startedAt, `subagents still belong to it: ${names}`, { done });
        return;
      }
      done = true;
      const cleared = new Set([...handedOver, ...record.saved]);
      const chats = leafFirst(await this.deps.listChats(workspaceId));
      // Moved subagents still live here, and maybe a chat started meanwhile. Archiving the
      // workspace, or a parent of theirs, would archive them too.
      const staying = new Set<string | null>();
      for (const chat of chats) {
        if (!cleared.has(chat.agentId) || staying.has(chat.agentId)) {
          staying.add(chat.agentId).add(chat.parentId);
        }
      }
      if (staying.size === 0) {
        await this.archive(workspaceId, startedAt, { done });
        return;
      }
      const names = chats.filter((chat) => staying.has(chat.agentId)).map(chatName);
      record.keptReason = `still working here: ${names.join(", ")}`;
      await this.handovers.put([record]);
      for (const chat of chats) {
        if (!staying.has(chat.agentId)) await this.deps.archiveChat(chat.agentId);
      }
      this.kept.add(workspaceId);
      this.mark(workspaceId, startedAt, record.keptReason, { done });
      // The chats that stayed may have closed meanwhile.
      await this.chatArchived(workspaceId);
    } catch (error) {
      this.fail(workspaceId, startedAt, getErrorMessage(error), { done });
    }
  }

  private async archive(
    workspaceId: string,
    startedAt: string,
    handover?: { done: boolean },
  ): Promise<void> {
    try {
      await this.deps.archive(workspaceId);
      this.states.delete(workspaceId);
      if (handover) await this.handovers.remove(workspaceId);
    } catch (error) {
      this.fail(workspaceId, startedAt, getErrorMessage(error), handover);
    }
  }

  /** `agent-home retire check` on each chat of the workspace, children first. */
  private async check(
    workspaceId: string,
    handedOver: readonly string[],
    fallbacksLeft: number,
    signal: AbortSignal,
    minutes: number,
  ): Promise<Plan> {
    const plan: Plan = {
      workspaceId,
      reasons: [],
      reader: [],
      fallbacks: [],
      cwd: null,
      checked: [],
    };
    try {
      const all = await this.deps.listChats(workspaceId);
      // A handed-over chat's subagents go to its taker, so they are not saved either.
      const leaving = withDescendants(all, handedOver);
      const chats = all.filter((chat) => !leaving.has(chat.agentId));
      plan.checked = chats.map((chat) => chat.agentId);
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
        signal.aborted ? `the checks did not finish in ${minutes} minutes` : getErrorMessage(error),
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
        : `the reader stopped: ${getErrorMessage(error)}`;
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
      // A chat on hold takes no messages: this one would wait in its queue until the time is up.
      await this.deps.endHold(chat.agentId);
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
      return `${name}: ${getErrorMessage(error)}`;
    } finally {
      await restore?.().catch((error: unknown) => {
        this.deps.logger.warn(
          { err: error, agentId: chat.agentId },
          "save_before_archive.model_restore_failed",
        );
      });
    }
  }

  private fail(
    workspaceId: string,
    startedAt: string,
    reason: string,
    handover?: { done: boolean },
  ): void {
    this.deps.logger.warn({ workspaceId, reason, handover }, "save_before_archive.failed");
    if (handover) void this.handovers.remove(workspaceId);
    this.mark(workspaceId, startedAt, reason, handover);
  }

  /** Shows on every client that the workspace stays, and why. */
  private mark(
    workspaceId: string,
    startedAt: string,
    reason: string,
    handover?: { done: boolean },
  ): void {
    this.states.set(workspaceId, {
      status: "failed",
      startedAt,
      reason,
      ...(handover ? { handover } : {}),
    });
    void this.deps.publish([workspaceId]).catch((error: unknown) => {
      this.deps.logger.warn({ err: error, workspaceId }, "save_before_archive.publish_failed");
    });
  }
}
