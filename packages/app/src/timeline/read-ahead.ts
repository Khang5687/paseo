import type { Agent } from "@/stores/session-store";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** How far down the list a chat still counts as one he may tap next. */
const LIKELY_CHATS = 30;
/** Reads and data one hour of an open app may cost, over all hosts together. */
export const READ_AHEAD_READS_PER_HOUR = 60;
export const READ_AHEAD_CHARS_PER_HOUR = 2_000_000;
/** Pause before a look at the list, so one that changes often starts one read and not many. */
const LOOK_MS = 1_000;
/** Pause after a link comes up. In its first two seconds the lists arrive and the host is at its busiest. */
const START_MS = 3_000;
/** Pause between two chats, for a tap that wants the link or the JS thread. */
const NEXT_MS = 200;

export interface ReadAheadChat {
  agentId: string;
  /** When the chat last finished, asked something or got a prompt. */
  newsAt: number;
}

/**
 * The chats he is likely to tap next, latest news first: those that finished or ask something, and
 * those with news in the last day. A chat that works is left out: half an answer reads like a whole
 * one, and the rest of it would have to be read again. A chat that another agent started has its own
 * row only when opened from its parent, so it does not count.
 */
export function selectReadAheadChats(agents: Iterable<Agent>, now: number): ReadAheadChat[] {
  const time = (agent: Agent) => agent.lastActivityAt.getTime();
  return [...agents]
    .filter(
      (agent) =>
        !agent.archivedAt &&
        !agent.background &&
        agent.parentAgentId === null &&
        (agent.turn.phase === "idle" || asks(agent)) &&
        (agent.requiresAttention === true || now - time(agent) < DAY_MS),
    )
    .sort((left, right) => time(right) - time(left))
    .slice(0, LIKELY_CHATS)
    .map((agent) => ({
      agentId: agent.id,
      newsAt: Math.max(
        agent.requiresAttention === true ? (agent.attentionTimestamp?.getTime() ?? 0) : 0,
        agent.lastUserMessageAt?.getTime() ?? 0,
      ),
    }));
}

function asks(agent: Agent): boolean {
  return agent.requiresAttention === true && agent.attentionReason === "permission";
}

export interface TimelineReadAheadSource {
  serverId: string;
  /** Chats worth reading, best first. */
  candidates(): readonly ReadAheadChat[];
  /** False while a chat loads: its messages must not wait behind these on a slow link. */
  isQuiet(): boolean;
  /** Brings one chat up to date on this device. Resolves to the size of the answers in characters. */
  read(agentId: string): Promise<number>;
}

export interface TimelineReadAhead {
  /** Looks for chats to read, now and whenever `wake` says the list changed. */
  start(source: TimelineReadAheadSource): { wake(): void; stop(): void };
}

/**
 * Reads the last messages of chats before he taps them. Messages on this device paint at once; the
 * others wait for the host. A chat is read once for each news it has. One chat at a time over all
 * hosts.
 */
export function createTimelineReadAhead(
  options: { now?: () => number; whenIdle?: (callback: () => void) => void } = {},
): TimelineReadAhead {
  const now = options.now ?? Date.now;
  const whenIdle = options.whenIdle ?? runWhenIdle;
  const spent: { at: number; chars: number }[] = [];
  /**
   * The news each chat was last read for, by host. It outlives the app leaving the screen, so a chat
   * that cannot be read is tried once and not each time the app comes back.
   */
  const readFor = new Map<string, Map<string, number>>();
  let line: Promise<unknown> = Promise.resolve();

  /** How long until the hour's share has room again. */
  const waitForRoom = (): number => {
    while (spent[0] && now() - spent[0].at >= HOUR_MS) spent.shift();
    const chars = spent.reduce((sum, read) => sum + read.chars, 0);
    if (spent.length < READ_AHEAD_READS_PER_HOUR && chars < READ_AHEAD_CHARS_PER_HOUR) return 0;
    return spent[0] ? spent[0].at + HOUR_MS - now() : 0;
  };

  return {
    start(source) {
      const known = readFor.get(source.serverId) ?? new Map<string, number>();
      readFor.set(source.serverId, known);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let isStopped = false;
      // One look at a time: from its pause until its read is done.
      let isLooking = false;
      let owesLook = false;
      // Takes the last read back until the next look: stopped meanwhile, it is not done.
      let undo: (() => void) | undefined;

      /** Reads the best chat that has news. Resolves to the pause before the next look, if any. */
      const readNext = async (): Promise<number | undefined> => {
        undo = undefined;
        const next = source
          .candidates()
          .find(({ agentId, newsAt }) => (known.get(agentId) ?? -1) < newsAt);
        if (!next) return undefined;
        const wait = source.isQuiet() ? waitForRoom() : LOOK_MS;
        if (wait > 0) return wait;
        const before = known.get(next.agentId);
        undo = () =>
          before === undefined ? known.delete(next.agentId) : known.set(next.agentId, before);
        known.set(next.agentId, next.newsAt);
        const read = { at: now(), chars: 0 };
        spent.push(read);
        try {
          read.chars = await source.read(next.agentId);
          undo = undefined;
        } catch {
          // The host does not hold it, or the link went and this stops.
        }
        return NEXT_MS;
      };

      const look = async (): Promise<void> => {
        // A host that goes away while it waits in line starts again with a new source.
        const pause = isStopped ? undefined : await readNext();
        isLooking = false;
        if (pause !== undefined) wake(pause);
        else if (owesLook) wake();
      };

      const wake = (delay = LOOK_MS): void => {
        if (isStopped) return;
        if (isLooking) {
          owesLook = true;
          return;
        }
        isLooking = true;
        owesLook = false;
        timer = setTimeout(() => whenIdle(() => void (line = line.then(look))), delay);
      };

      wake(START_MS);
      return {
        wake: () => wake(),
        stop() {
          isStopped = true;
          clearTimeout(timer);
          undo?.();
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
