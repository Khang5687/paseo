import type { Agent } from "@/stores/session-store";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** Chats and data one hour of an open app may cost, over all hosts together. */
export const READ_AHEAD_CHATS_PER_HOUR = 30;
export const READ_AHEAD_CHARS_PER_HOUR = 2_000_000;
/** Pause before a look at the list, so one that changes often starts one read and not many. */
const LOOK_MS = 1_000;
/** Pause between two chats, for a tap that wants the link or the JS thread. */
const NEXT_MS = 200;

/**
 * The chats he is likely to tap next, best first: those that finished or ask something, then those
 * with news in the last day. A chat that another agent started has its own row only when opened from
 * its parent, so it does not count.
 */
export function selectReadAheadAgentIds(agents: Iterable<Agent>, now: number): string[] {
  const time = (agent: Agent) => agent.lastActivityAt.getTime();
  return [...agents]
    .filter(
      (agent) =>
        !agent.archivedAt &&
        !agent.background &&
        agent.parentAgentId === null &&
        (agent.requiresAttention === true || now - time(agent) < DAY_MS),
    )
    .sort(
      (left, right) =>
        Number(right.requiresAttention === true) - Number(left.requiresAttention === true) ||
        time(right) - time(left),
    )
    .slice(0, READ_AHEAD_CHATS_PER_HOUR)
    .map((agent) => agent.id);
}

export interface TimelineReadAheadSource {
  /** Chats worth reading, best first. */
  candidates(): readonly string[];
  /** Whether a chat has messages on this device, in memory or saved. */
  has(agentId: string): Promise<boolean>;
  /** False while a chat loads: its messages must not wait behind these on a slow link. */
  isQuiet(): boolean;
  /** Reads and saves the last page of one chat. Resolves to its size in characters. */
  read(agentId: string): Promise<number>;
}

export interface TimelineReadAhead {
  /** Looks for chats to read, now and whenever `wake` says the list changed. */
  start(source: TimelineReadAheadSource): { wake(): void; stop(): void };
}

/**
 * Reads the last messages of chats before he taps them. A saved chat paints at once; one that is new
 * to this device waits for its host first. One chat at a time over all hosts, and never twice.
 */
export function createTimelineReadAhead(
  options: { now?: () => number; whenIdle?: (callback: () => void) => void } = {},
): TimelineReadAhead {
  const now = options.now ?? Date.now;
  const whenIdle = options.whenIdle ?? runWhenIdle;
  const spent: { at: number; chars: number }[] = [];
  let line: Promise<unknown> = Promise.resolve();

  /** How long until the hour's share has room again. */
  const waitForRoom = (): number => {
    while (spent[0] && now() - spent[0].at >= HOUR_MS) spent.shift();
    const chars = spent.reduce((sum, read) => sum + read.chars, 0);
    if (spent.length < READ_AHEAD_CHATS_PER_HOUR && chars < READ_AHEAD_CHARS_PER_HOUR) return 0;
    return spent[0] ? spent[0].at + HOUR_MS - now() : 0;
  };

  return {
    start(source) {
      const known = new Set<string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let isStopped = false;

      const step = async (): Promise<void> => {
        for (const agentId of source.candidates()) {
          if (known.has(agentId)) continue;
          if (await source.has(agentId)) {
            known.add(agentId);
            continue;
          }
          if (isStopped) return;
          const wait = source.isQuiet() ? waitForRoom() : LOOK_MS;
          if (wait > 0) {
            wake(wait);
            return;
          }
          known.add(agentId);
          const read = { at: now(), chars: 0 };
          spent.push(read);
          try {
            read.chars = await source.read(agentId);
          } finally {
            wake(NEXT_MS);
          }
          return;
        }
      };

      const wake = (delay = LOOK_MS): void => {
        if (isStopped || timer !== undefined) return;
        timer = setTimeout(() => {
          whenIdle(() => {
            timer = undefined;
            if (isStopped) return;
            // A host that goes away mid-read starts again with a new source.
            line = line.then(() => (isStopped ? undefined : step())).catch(() => undefined);
          });
        }, delay);
      };

      wake();
      return {
        wake: () => wake(),
        stop() {
          isStopped = true;
          clearTimeout(timer);
        },
      };
    },
  };
}

function runWhenIdle(callback: () => void): void {
  if (typeof requestIdleCallback === "function") requestIdleCallback(callback, { timeout: 2_000 });
  else callback();
}

export const timelineReadAhead = createTimelineReadAhead();
