import { randomUUID } from "node:crypto";
import type {
  AgentBackgroundWorkItemPayload,
  AgentBackgroundWorkSummary,
} from "@getpaseo/protocol/messages";

/** A registered script's state on its item (see script-jobs/). */
export type AgentBackgroundWorkJob = NonNullable<AgentBackgroundWorkItemPayload["job"]>;

export interface AgentBackgroundWorkInput {
  id: string;
  /** Provider-neutral kind; consumers treat unknown kinds as other work. */
  kind: string;
  description: string | null;
  command?: string;
  canStop?: boolean;
  /** The last lines the work printed, oldest first, at most 20. */
  outputTail?: string[];
  /** The agent's turn is blocked until this work ends. */
  waitedOn?: boolean;
}

export interface AgentBackgroundWorkItem extends AgentBackgroundWorkInput {
  /** The page the work is about, when it has one (a watched pull request). */
  url?: string;
  startedAt: string;
  nextRunAt?: string;
  /** Listed, not running; see `countsAsRunning`. */
  idle?: boolean;
  stopToken?: string;
  job?: AgentBackgroundWorkJob;
}

export interface DaemonBackgroundWorkKey {
  agentId: string;
  namespace: "heartbeat" | "change-request-watch" | "script-job" | "run-tell";
  id: string;
}

export interface DaemonBackgroundWorkInput extends DaemonBackgroundWorkKey {
  kind: string;
  description: string | null;
  startedAt: string;
  /** Scheduled work: when it next fires. */
  nextRunAt?: string;
  url?: string;
  /** What the work delivered so far, oldest first, at most 20. */
  outputTail?: string[];
  countsAsRunning?: boolean;
  /** False for work the daemon cannot stop itself; absent means it can. */
  canStop?: boolean;
  job?: AgentBackgroundWorkJob;
  stop: () => Promise<void>;
}

interface DaemonBackgroundWork {
  item: AgentBackgroundWorkItem;
  namespace: DaemonBackgroundWorkKey["namespace"];
  countsAsRunning: boolean;
  stop: DaemonBackgroundWorkInput["stop"];
}

const HEARTBEAT_ID_PREFIX = "heartbeat:";
const DAEMON_ID_PREFIX = "daemon:";
const PROVIDER_ID_ESCAPE = "provider:";

export function isDaemonBackgroundWorkItem(item: { id: string }): boolean {
  return item.id.startsWith(HEARTBEAT_ID_PREFIX) || item.id.startsWith(DAEMON_ID_PREFIX);
}

function daemonItemId({ namespace, id }: DaemonBackgroundWorkKey): string {
  return namespace === "heartbeat"
    ? HEARTBEAT_ID_PREFIX + id
    : `${DAEMON_ID_PREFIX}${namespace}:${id}`;
}

function encodeProviderItemId(id: string): string {
  // Preserve existing wire IDs outside the reserved namespaces.
  return isDaemonBackgroundWorkItem({ id }) || id.startsWith(PROVIDER_ID_ESCAPE)
    ? PROVIDER_ID_ESCAPE + id
    : id;
}

/**
 * Live inventory per agent. Providers replace their entire contribution with `apply`.
 * Daemon services publish individual items that outlive provider sessions.
 */
export class AgentBackgroundWorkStore {
  private readonly providerItems = new Map<string, AgentBackgroundWorkItem[]>();
  private readonly daemonItems = new Map<string, Map<string, DaemonBackgroundWork>>();

  apply(
    agentId: string,
    inputs: readonly AgentBackgroundWorkInput[],
    timestamp: string = new Date().toISOString(),
  ): AgentBackgroundWorkItem[] | null {
    const previous = this.providerItems.get(agentId);
    const previousById = new Map(previous?.map((item) => [item.id, item]));
    const seen = new Set<string>();
    const next: AgentBackgroundWorkItem[] = [];
    for (const input of inputs) {
      const id = encodeProviderItemId(input.id);
      if (seen.has(id)) continue;
      seen.add(id);
      next.push({
        id,
        kind: input.kind,
        description: input.description,
        ...(input.command ? { command: input.command } : {}),
        ...(input.outputTail?.length ? { outputTail: input.outputTail } : {}),
        ...(input.waitedOn ? { waitedOn: true } : {}),
        ...(input.canStop
          ? { canStop: true, stopToken: previousById.get(id)?.stopToken ?? randomUUID() }
          : {}),
        startedAt: previousById.get(id)?.startedAt ?? timestamp,
      });
    }
    if (previous && sameItems(previous, next)) return null;
    this.providerItems.set(agentId, next);
    return this.list(agentId);
  }

  setDaemonBackgroundWork(input: DaemonBackgroundWorkInput): AgentBackgroundWorkItem[] | null {
    const {
      agentId,
      namespace,
      kind,
      description,
      startedAt,
      nextRunAt,
      url,
      outputTail,
      countsAsRunning = true,
      canStop = true,
      job,
      stop,
    } = input;
    const id = daemonItemId(input);
    const items = this.daemonItems.get(agentId) ?? new Map<string, DaemonBackgroundWork>();
    const previous = items.get(id);
    const item: AgentBackgroundWorkItem = {
      id,
      kind,
      description,
      ...(url ? { url } : {}),
      ...(outputTail?.length ? { outputTail } : {}),
      startedAt,
      ...(nextRunAt ? { nextRunAt } : {}),
      ...(countsAsRunning ? {} : { idle: true }),
      ...(canStop ? { canStop: true, stopToken: previous?.item.stopToken ?? randomUUID() } : {}),
      ...(job ? { job } : {}),
    };
    items.set(id, { item, namespace, countsAsRunning, stop });
    this.daemonItems.set(agentId, items);
    return previous?.countsAsRunning === countsAsRunning && sameItems([previous.item], [item])
      ? null
      : this.list(agentId);
  }

  removeDaemonBackgroundWork(key: DaemonBackgroundWorkKey): AgentBackgroundWorkItem[] | null {
    const { agentId } = key;
    const items = this.daemonItems.get(agentId);
    if (!items?.delete(daemonItemId(key))) return null;
    if (items.size === 0) this.daemonItems.delete(agentId);
    return this.list(agentId);
  }

  async stopDaemon(agentId: string, itemId: string, stopToken: string): Promise<void> {
    const work = this.daemonItems.get(agentId)?.get(itemId);
    if (!work || work.item.stopToken !== stopToken) {
      throw new Error("Background work is no longer available to stop");
    }
    await work.stop();
  }

  authorizeProviderStop(agentId: string, itemId: string, stopToken: string): string {
    const item = this.providerItems.get(agentId)?.find(({ id }) => id === itemId);
    if (!item?.canStop || item.stopToken !== stopToken) {
      throw new Error("Background work is no longer available to stop");
    }
    return itemId.startsWith(PROVIDER_ID_ESCAPE) ? itemId.slice(PROVIDER_ID_ESCAPE.length) : itemId;
  }

  list(agentId: string): AgentBackgroundWorkItem[] {
    const items = [...(this.providerItems.get(agentId) ?? [])];
    for (const { item } of this.daemonItems.get(agentId)?.values() ?? []) {
      items.push(item);
    }
    return items;
  }

  summary(agentId: string): AgentBackgroundWorkSummary | undefined {
    const items = this.providerItems.get(agentId);
    const daemonItems = this.daemonItems.get(agentId);
    if (!items && !daemonItems) return undefined;

    const count = (items?.length ?? 0) + (daemonItems?.size ?? 0);
    const { runningCount, heartbeatCount, nextRunAt } = daemonWorkTally(
      items?.length ?? 0,
      daemonItems,
    );
    const summary: AgentBackgroundWorkSummary = { count };
    if (runningCount !== count) summary.runningCount = runningCount;
    if (heartbeatCount > 0) summary.heartbeatCount = heartbeatCount;
    if (nextRunAt) summary.nextRunAt = nextRunAt;
    const waitingOn = waitingOnSummary(items);
    if (waitingOn) summary.waitingOn = waitingOn;
    const scriptJobs = scriptJobsSummary(daemonItems);
    if (scriptJobs.length > 0) summary.scriptJobs = scriptJobs;
    return summary;
  }

  clear(agentId: string): AgentBackgroundWorkItem[] | null {
    if (!this.providerItems.delete(agentId)) return null;
    return this.list(agentId);
  }
}

/** Running, heartbeat and soonest next-run counts over the daemon's own items. */
function daemonWorkTally(
  providerRunningCount: number,
  daemonItems: ReadonlyMap<string, DaemonBackgroundWork> | undefined,
): { runningCount: number; heartbeatCount: number; nextRunAt: string | undefined } {
  let runningCount = providerRunningCount;
  let heartbeatCount = 0;
  let nextRunAt: string | undefined;
  for (const work of daemonItems?.values() ?? []) {
    if (work.countsAsRunning) runningCount++;
    if (work.namespace === "heartbeat") heartbeatCount++;
    const at = work.item.nextRunAt;
    if (at && (!nextRunAt || Date.parse(at) < Date.parse(nextRunAt))) nextRunAt = at;
  }
  return { runningCount, heartbeatCount, nextRunAt };
}

/** The first job the provider says the agent's turn is blocked on. */
function waitingOnSummary(
  items: readonly AgentBackgroundWorkItem[] | undefined,
): AgentBackgroundWorkSummary["waitingOn"] {
  const waited = items?.find((item) => item.waitedOn);
  if (!waited) return undefined;
  return { itemId: waited.id, title: waited.description ?? waited.command ?? "" };
}

/** Script jobs, newest first: the sidebar and the chat name the newest running one. */
function scriptJobsSummary(
  daemonItems: ReadonlyMap<string, DaemonBackgroundWork> | undefined,
): NonNullable<AgentBackgroundWorkSummary["scriptJobs"]> {
  const jobs: { itemId: string; title: string; running: boolean; startedAt: number }[] = [];
  for (const { item } of daemonItems?.values() ?? []) {
    if (!item.job) continue;
    jobs.push({
      itemId: item.id,
      title: item.description ?? "",
      running: item.job.status === "running",
      startedAt: Date.parse(item.startedAt),
    });
  }
  return jobs
    .sort((left, right) => right.startedAt - left.startedAt)
    .map(({ itemId, title, running }) => ({ itemId, title, running }));
}

function sameItems(
  left: readonly AgentBackgroundWorkItem[],
  right: readonly AgentBackgroundWorkItem[],
): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return (
        item.id === other.id &&
        item.kind === other.kind &&
        item.description === other.description &&
        item.command === other.command &&
        item.url === other.url &&
        item.canStop === other.canStop &&
        item.stopToken === other.stopToken &&
        item.startedAt === other.startedAt &&
        item.nextRunAt === other.nextRunAt &&
        item.waitedOn === other.waitedOn &&
        item.idle === other.idle &&
        sameJob(item.job, other.job) &&
        sameLines(item.outputTail, other.outputTail)
      );
    })
  );
}

function sameJob(
  left: AgentBackgroundWorkJob | undefined,
  right: AgentBackgroundWorkJob | undefined,
) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.logPath === right.logPath &&
    left.estimateMs === right.estimateMs &&
    left.status === right.status &&
    left.endedAt === right.endedAt &&
    left.summary === right.summary
  );
}

function sameLines(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((line, index) => line === right[index]);
}
