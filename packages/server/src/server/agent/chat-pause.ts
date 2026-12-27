import { getParentAgentIdFromLabels, isMainAgentLabels } from "@getpaseo/protocol/agent-labels";

// Fork (docs/pause.md): Pause for one chat, and On hold for a main agent, which is the same pause
// reaching every subagent under it on this host.

/** `pausedBy` names the main agent whose hold paused the chat: itself, or one above it. */
export interface ChatPause {
  pausedAt?: string;
  pausedBy?: string;
}

/** A chat as the pause rules read it, loaded or only stored. */
export interface PausableChat extends ChatPause {
  id: string;
  labels: Readonly<Record<string, string>>;
}

/** The next pause of a chat; null leaves it as it is, `{}` ends it. */
export type PauseChange = (current: PausableChat) => ChatPause | null;

export interface ChatPauseHost {
  /** Null for an unknown chat, and for an archived one: it holds nothing and wakes for nothing. */
  read(agentId: string): Promise<PausableChat | null>;
  /** Every chat that is not archived. */
  list(): Promise<PausableChat[]>;
  /** Writes and announces the change. True when it changed. The caller is in the chat's lane. */
  write(agentId: string, change: PauseChange): Promise<boolean>;
  /** Runs `task` after the chat's lifecycle changes that are already in line. */
  inLane<T>(agentId: string, task: () => Promise<T>): Promise<T>;
  /** Work that goes on after the owner's own chat has changed. */
  inBackground(task: Promise<void>): void;
  onChildError(agentId: string, error: unknown): void;
}

export class ChatPauses {
  constructor(private readonly host: ChatPauseHost) {}

  /**
   * Pauses the chat after its current turn, or resumes it. A main agent goes on hold: its
   * subagents follow in the background, so one that is slow to start delays nobody.
   */
  async set(agentId: string, paused: boolean): Promise<boolean> {
    const changed = await this.host.inLane(agentId, () =>
      this.host.write(agentId, (current) => {
        if (Boolean(current.pausedAt) === paused) return null;
        if (!paused) return {};
        const pausedAt = new Date().toISOString();
        return isMainAgentLabels(current.labels) ? { pausedAt, pausedBy: agentId } : { pausedAt };
      }),
    );
    if (changed) {
      this.host.inBackground(paused ? this.holdSubagents(agentId) : this.wakeSubagents(agentId));
    }
    return changed;
  }

  /**
   * The chat was archived, and its own subagents with it. What it held and is still open wakes:
   * nothing else would ever wake it.
   */
  holderArchived(agentId: string): void {
    this.host.inBackground(this.wakeSubagents(agentId));
  }

  /**
   * Holds a subagent that a held chat started in its last turn. The caller is in the new chat's
   * lane, before its first prompt goes out.
   */
  async holdNewSubagent(agentId: string): Promise<void> {
    const rootId = await this.findHoldAbove(agentId);
    if (rootId) await this.holdOne(agentId, rootId);
  }

  private async holdSubagents(rootId: string): Promise<void> {
    if (!(await this.isHolding(rootId))) return;
    const seen = new Set([rootId]);
    let parents = new Set([rootId]);
    while (parents.size > 0) {
      const children = (await this.host.list()).filter((chat) => {
        const parentId = getParentAgentIdFromLabels(chat.labels);
        return parentId !== null && parents.has(parentId) && !seen.has(chat.id);
      });
      for (const child of children) seen.add(child.id);
      await this.eachInLane(children, (child) => this.holdOne(child.id, rootId));
      parents = new Set(children.map((child) => child.id));
    }
  }

  /** Wakes what this hold paused, found by its mark, so a chat that moved away wakes too. */
  private async wakeSubagents(rootId: string): Promise<void> {
    const held = (await this.host.list()).filter((chat) => chat.pausedBy === rootId);
    await this.eachInLane(held, async (chat) => {
      if (await this.isHolding(rootId)) return;
      await this.wakeOne(chat.id, rootId);
    });
  }

  private async holdOne(agentId: string, rootId: string): Promise<void> {
    if (!(await this.isHolding(rootId))) return;
    const held = await this.host.write(agentId, (current) =>
      current.pausedAt ? null : { pausedAt: new Date().toISOString(), pausedBy: rootId },
    );
    // A Resume may have looked for held chats before this one was written.
    if (held && !(await this.isHolding(rootId))) await this.wakeOne(agentId, rootId);
  }

  private async wakeOne(agentId: string, rootId: string): Promise<void> {
    // Archived together with its holder: it keeps the mark, so Undo brings the whole hold back.
    if (!(await this.host.read(agentId))) return;
    await this.host.write(agentId, (current) => (current.pausedBy === rootId ? {} : null));
  }

  private async eachInLane(
    chats: readonly PausableChat[],
    task: (chat: PausableChat) => Promise<void>,
  ): Promise<void> {
    await Promise.all(
      chats.map((chat) =>
        this.host
          .inLane(chat.id, () => task(chat))
          .catch((error: unknown) => this.host.onChildError(chat.id, error)),
      ),
    );
  }

  private async isHolding(rootId: string): Promise<boolean> {
    return (await this.host.read(rootId))?.pausedBy === rootId;
  }

  /** The hold a new chat falls under: its parent's, or one further up past chats paused alone. */
  private async findHoldAbove(agentId: string): Promise<string | null> {
    const seen = new Set([agentId]);
    let chat = await this.host.read(agentId);
    while (chat) {
      const parentId = getParentAgentIdFromLabels(chat.labels);
      if (!parentId || seen.has(parentId)) return null;
      seen.add(parentId);
      chat = await this.host.read(parentId);
      if (chat?.pausedBy) return chat.pausedBy;
      if (!chat?.pausedAt) return null;
    }
    return null;
  }
}
