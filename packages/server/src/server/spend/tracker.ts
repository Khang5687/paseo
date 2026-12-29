import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type { ResolvedSpendWarningConfig } from "@getpaseo/protocol/spend/schemas";
import { writeJsonFileAtomic } from "../atomic-file.js";
import type { AgentManager, ManagedAgent } from "../agent/agent-manager.js";
import { SpendLedger, spendFileSchema } from "./ledger.js";

// Fork-only (docs/spend.md). Feeds the ledger from agent state, saves it to
// $PASEO_HOME/spend.json, and fires the spend warning: once per chat per window, when one chat
// spends more than the limit inside the window.

const SAVE_DELAY_MS = 5_000;
const COMPACT_EVERY_MS = 60 * 60 * 1000;

export interface SpendWarningEvent {
  agentId: string;
  workspaceId: string | undefined;
  title: string | null;
  spentUsd: number;
  windowMinutes: number;
  /** About how much one turn costs in the window: the push's second line. */
  perTurnUsd: number | null;
}

export interface SpendTrackerDependencies {
  paseoHome: string;
  logger: Logger;
  agents: Pick<AgentManager, "subscribe">;
  getConfig(): ResolvedSpendWarningConfig;
  projectIdForWorkspace(workspaceId: string): Promise<string | null>;
  onWarning(event: SpendWarningEvent): void;
  now?: () => number;
  saveDelayMs?: number;
}

export class SpendTracker {
  private ledger: SpendLedger;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly lifecycles = new Map<string, ManagedAgent["lifecycle"]>();
  /** Turns ended per chat with their time, for the "about $1 a turn" line. */
  private readonly turnEnds = new Map<string, number[]>();
  private unsubscribe: (() => void) | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private compactTimer: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SpendTrackerDependencies) {
    this.now = deps.now ?? Date.now;
    this.filePath = join(deps.paseoHome, "spend.json");
    this.ledger = new SpendLedger(null, this.now());
  }

  async start(): Promise<void> {
    this.ledger = new SpendLedger(await this.load(), this.now());
    if (this.ledger.compact(this.now())) this.scheduleSave();
    this.unsubscribe = this.deps.agents.subscribe(
      (event) => {
        if (event.type === "agent_state") this.observe(event.agent);
      },
      { replayState: false },
    );
    this.compactTimer = setInterval(() => {
      if (this.ledger.compact(this.now())) this.scheduleSave();
    }, COMPACT_EVERY_MS);
    this.compactTimer.unref?.();
  }

  async close(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    clearInterval(this.compactTimer ?? undefined);
    this.compactTimer = null;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      await this.save();
    }
    await this.saving;
  }

  report(input: { todayStartMs: number; weekStartMs: number }) {
    return this.ledger.report(input);
  }

  spentSince(agentId: string, sinceMs: number): number {
    return this.ledger.spentSince(agentId, sinceMs);
  }

  /** Records one agent state. Exposed for tests; the subscription calls it. */
  observe(agent: ManagedAgent): void {
    if (agent.internal) return;
    const nowMs = this.now();
    const previousLifecycle = this.lifecycles.get(agent.id);
    this.lifecycles.set(agent.id, agent.lifecycle);
    const turnEnded = previousLifecycle === "running" && agent.lifecycle !== "running";
    const added = this.ledger.observeTotal({
      agentId: agent.id,
      totalUsd: agent.lastUsage?.totalCostUsd,
      nowMs,
      createdAtMs: agent.createdAt.getTime(),
      workspaceId: agent.workspaceId,
    });
    if (turnEnded) {
      this.ledger.observeTurnEnd({ agentId: agent.id, nowMs, workspaceId: agent.workspaceId });
      const ends = this.turnEnds.get(agent.id) ?? [];
      ends.push(nowMs);
      // Only the window's turns matter; a long chat must not grow this forever.
      if (ends.length > 200) ends.splice(0, ends.length - 200);
      this.turnEnds.set(agent.id, ends);
      this.scheduleSave();
    }
    if (added <= 0) return;
    this.scheduleSave();
    void this.checkWarning(agent, nowMs).catch((error) => {
      this.deps.logger.warn({ err: error, agentId: agent.id }, "Spend warning check failed");
    });
  }

  private async checkWarning(agent: ManagedAgent, nowMs: number): Promise<void> {
    const config = this.deps.getConfig();
    if (!config.enabled) return;
    const windowMs = config.windowMinutes * 60_000;
    const sinceMs = nowMs - windowMs;
    const spentUsd = this.ledger.spentSince(agent.id, sinceMs);
    if (spentUsd <= config.amountUsd) return;
    const warnedAt = this.ledger.warnedAt(agent.id);
    if (warnedAt !== undefined && nowMs - warnedAt < windowMs) return;
    if (agent.workspaceId && config.mutedProjectIds.length > 0) {
      const projectId = await this.deps.projectIdForWorkspace(agent.workspaceId);
      if (projectId && config.mutedProjectIds.includes(projectId)) return;
    }
    // Checked again after the await: two cost updates in a row must not both fire.
    const warnedSince = this.ledger.warnedAt(agent.id);
    if (warnedSince !== undefined && nowMs - warnedSince < windowMs) return;
    this.ledger.markWarned(agent.id, nowMs);
    this.scheduleSave();
    const ends = (this.turnEnds.get(agent.id) ?? []).filter((at) => at >= sinceMs);
    this.turnEnds.set(agent.id, ends);
    this.deps.onWarning({
      agentId: agent.id,
      workspaceId: agent.workspaceId,
      title: agent.config.title ?? null,
      spentUsd,
      windowMinutes: config.windowMinutes,
      perTurnUsd: ends.length > 0 ? spentUsd / ends.length : null,
    });
  }

  private async load() {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch {
      return null;
    }
    try {
      return spendFileSchema.parse(JSON.parse(text));
    } catch (error) {
      this.deps.logger.warn(
        { err: error, path: this.filePath },
        "Spend file unreadable; starting over",
      );
      return null;
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, this.deps.saveDelayMs ?? SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  private save(): Promise<void> {
    this.saving = this.saving
      .then(() => writeJsonFileAtomic(this.filePath, this.ledger.toJSON()))
      .catch((error) => {
        this.deps.logger.warn({ err: error, path: this.filePath }, "Failed to save spend file");
      });
    return this.saving;
  }
}
