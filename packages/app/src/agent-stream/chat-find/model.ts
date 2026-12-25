import type { AgentTimelineSearchPayload } from "@getpaseo/client/internal/daemon-client";
import { findPattern } from "@getpaseo/protocol/search/find-text";
import type { StreamItem } from "@/types/stream";
import { countMessageMatches, isMessageItem, type MessageItem } from "./loaded-text";
import { LookAhead, type ShowPage } from "./look-ahead";
import type { ChatFindTerms } from "./types";

type Role = "user" | "assistant";

/** One message that holds the words. */
interface Match {
  /** Null while the message is not loaded; only the host knows about it then. */
  id: string | null;
  role: Role;
  anchorSeq: number;
  seq: number;
  /** An estimate until the message has been on screen, the rendered count after. */
  count: number;
}
/** `occurrence` counts from the start of the message, as the text reads. */
type Current = Match & { occurrence: number };
type Location = Omit<Match, "id">;

/** Older is the next match: the search starts at the newest one and walks up the chat. */
type Direction = "older" | "newer";

/**
 * Why a search stopped, so the widget can say something true. `connection` is the
 * host call itself failing, `historyChanged` is the timeline moving under a result
 * set, and `reveal` is a located match that never made it onto the screen.
 */
export type ChatFindFailure = "connection" | "historyChanged" | "reveal";

class ChatFindFailureError extends Error {
  constructor(
    readonly failure: ChatFindFailure,
    options?: { cause: unknown },
  ) {
    super(`Chat find failed: ${failure}`, options);
  }
}

function tagged<T>(failure: ChatFindFailure, operation: Promise<T>): Promise<T> {
  return operation.catch((cause: unknown) => {
    throw cause instanceof ChatFindFailureError
      ? cause
      : new ChatFindFailureError(failure, { cause });
  });
}

interface Snapshot extends ChatFindProgress {
  open: boolean;
  query: string;
  anyAccent: boolean;
  /** `loading` fetches the selected match from the host; `revealing` brings it on screen. */
  phase: "idle" | "searching" | "loading" | "revealing" | "ready" | "error";
  selectedItemId: string | null;
  /** With `ready` the matches of the loaded messages are there; the rest of the chat is missing. */
  failure: ChatFindFailure | null;
}
interface ChatFindProgress {
  /** Position across the whole chat, 0 for the newest match. */
  occurrence: number;
  count: number;
  /** False while messages remain to be searched, so there may be more matches than `count`. */
  complete: boolean;
}
export interface ChatFindOperations {
  /** Whether the host reads "duoc" as "được". Such a host also answers in milliseconds. */
  anyAccent(): boolean;
  search(terms: ChatFindTerms, cursor?: number): Promise<AgentTimelineSearchPayload>;
  load(epoch: string, seq: number): Promise<unknown>;
  /** Reads the page `load` would, but the chat stays as it is until the answer is called. */
  readAhead(epoch: string, seq: number): Promise<ShowPage>;
  /** `occurrence` -1 is the last one in the message. */
  reveal(
    messageId: string,
    terms: ChatFindTerms,
    occurrence: number,
    signal: AbortSignal,
  ): Promise<{ occurrence: number; count: number }>;
  clear(): void;
  /** Set where a message is one stop, however often it holds the words. */
  oneStopPerMessage?: boolean;
}

const LAST = -1;
/** Longest stretch of searching loaded messages, so typing keeps up on a slow phone. */
const SCAN_SLICE_MS = 8;
/** A streaming reply changes many times a second. */
const RESCAN_DELAY_MS = 300;
/** A long reply is parsed whole each time it grew, so its rescans rest this much longer. */
const RESCAN_REST = 20;
/** An older host reads the whole chat for every question. */
const SLOW_HOST_DELAY_MS = 250;
/** One or two letters match nearly everywhere, and mostly more are coming that need the host's room. */
const SHORT_QUERY_DELAY_MS = 150;
const SHORT_QUERY_LETTERS = 2;
/** Questions one host answers at a time. A fast one gets a second, so a far host is not waited for. */
const OPEN_QUESTIONS = { fast: 2, slow: 1 };
const LOAD_DEADLINE_MS = 5000;
/** Typing and quick steps pass by without a page read for each match. */
const LOOK_AHEAD_DELAY_MS = 300;
/** After a rest this much longer at the newest match, the page of the oldest is read too. */
const OLDEST_AHEAD_DELAY_MS = 700;
/** How many matches further up a page is read ahead for. */
const LOOK_AHEAD_REACH = 3;

const NOTHING_FOUND = { selectedItemId: null, occurrence: 0, count: 0, complete: false };

function roleOf(item: MessageItem): Role {
  return item.kind === "user_message" ? "user" : "assistant";
}

/** Messages of one role never share a seq, and a growing one keeps the seq it started at. */
function isSameMessage(a: Location, b: Location): boolean {
  return a.role === b.role && a.anchorSeq <= b.seq && b.anchorSeq <= a.seq;
}

/** Whether typing on (or deleting) leads from one query to the other. */
function continuesQuery(before: string, after: string): boolean {
  const [a, b] = [before.trim().toLowerCase(), after.trim().toLowerCase()];
  return a !== "" && b !== "" && (a.startsWith(b) || b.startsWith(a));
}

/**
 * Finds words in one chat. The loaded messages are searched here at once; the host is asked at the
 * same time for the rest. A loaded message is always counted from its own text, so the host's
 * answer adds messages and never moves the reader.
 */
export class ChatFindModel {
  private state: Snapshot = {
    ...NOTHING_FOUND,
    open: false,
    query: "",
    anyAccent: false,
    phase: "idle",
    failure: null,
  };
  private listeners = new Set<() => void>();
  private historyListeners = new Set<() => void>();

  private items: StreamItem[] = [];
  private epoch: string | null = null;
  /** The latest rewind applied to the history. A rewind keeps the epoch and retires messages. */
  private rewindSeq: number | null = null;

  /** Null when no search is on. */
  private pattern: RegExp | null = null;
  private resultEpoch: string | null = null;
  /** The end of the loaded history when the search started. */
  private searchedSeq: number | null = null;
  private host: "asking" | "done" | "failed" = "asking";
  /** What the host found, in history order. */
  private locations: Location[] = [];
  private counts = new Map<string, { text: string; count: number }>();
  /** Messages that turned out not to show the words that are in their text. */
  private undisplayed = new Set<string>();
  /** Items from this index on are counted. */
  private uncounted = 0;
  private scanned = false;
  /** How long the last turn that counted a message took. */
  private scanMs = 0;
  /** Newest first. */
  private matches: Match[] = [];
  private current: Current | null = null;
  /** The search picked its first match, or found none; from here only the reader moves. */
  private started = false;
  /** The first match reached the screen. */
  private shown = false;
  /** A match is on its way to the screen. */
  private stepping = false;
  /** A step whose match is not known yet: more messages are being counted, here or by the host. */
  private waiting: Direction | null = null;

  private searching = new AbortController();
  private step = new AbortController();
  private askTimer: ReturnType<typeof setTimeout> | undefined;
  private scanTimer: ReturnType<typeof setTimeout> | undefined;
  private lookAheadTimer: ReturnType<typeof setTimeout> | undefined;
  /** The questions the host has not answered yet. */
  private asking = new Set<Promise<AgentTimelineSearchPayload>>();
  private lookAhead: LookAhead;

  constructor(private operations: ChatFindOperations) {
    this.lookAhead = new LookAhead((epoch, seq) => operations.readAhead(epoch, seq));
  }

  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish(change: Partial<Snapshot>) {
    const next = { ...this.state, ...change };
    const keys = Object.keys(change) as (keyof Snapshot)[];
    if (keys.every((key) => next[key] === this.state[key])) return;
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }

  readonly open = () => {
    if (this.state.open) return;
    this.publish({ open: true });
    if (this.state.query) {
      this.setQuery(this.state.query);
    } else if (this.operations.anyAccent()) {
      // An empty question makes the host read the chat now, so the first letter finds it ready.
      this.ask({ text: "", anyAccent: true }, this.searching.signal).catch(() => {});
    }
  };
  readonly close = () => {
    this.reset();
    this.publish({ ...NOTHING_FOUND, open: false, phase: "idle", failure: null });
  };
  readonly setQuery = (query: string) => {
    const kept = continuesQuery(this.state.query, query) ? this.current : null;
    this.reset();
    const anyAccent = this.operations.anyAccent();
    this.pattern = findPattern(query, { anyAccent });
    this.searchedSeq = this.items.reduce<number | null>(
      (last, { timelineCursor }) =>
        timelineCursor ? Math.max(last ?? 0, timelineCursor.seq) : last,
      null,
    );
    this.publish({
      ...NOTHING_FOUND,
      query,
      anyAccent,
      phase: this.pattern ? "searching" : "idle",
      failure: null,
    });
    if (!this.pattern) return;
    const { signal } = this.searching;
    const isShort = [...query.trim()].length <= SHORT_QUERY_LETTERS;
    if (anyAccent && !isShort) void this.askHost(signal);
    else {
      this.askTimer = setTimeout(
        this.askNow,
        anyAccent ? SHORT_QUERY_DELAY_MS : SLOW_HOST_DELAY_MS,
      );
    }
    if (kept?.id) this.stayOn(kept.id, kept.occurrence);
    this.scan();
  };
  readonly retry = () => this.setQuery(this.state.query);
  /** The next older match. */
  readonly next = () => this.move("older");
  readonly previous = () => this.move("newer");

  /** Ends the search and everything it started. */
  private reset() {
    this.searching.abort();
    this.searching = new AbortController();
    this.step.abort();
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    clearTimeout(this.scanTimer);
    clearTimeout(this.lookAheadTimer);
    this.lookAhead.drop();
    this.scanTimer = undefined;
    this.operations.clear();
    this.pattern = null;
    this.resultEpoch = null;
    this.host = "asking";
    this.locations = [];
    this.counts.clear();
    this.undisplayed.clear();
    this.uncounted = this.items.length;
    this.scanned = false;
    this.matches = [];
    this.current = null;
    this.started = false;
    this.shown = false;
    this.stepping = false;
    this.waiting = null;
  }
  private fail(error: unknown, signal: AbortSignal) {
    if (signal.aborted) return;
    this.reset();
    this.publish({
      phase: "error",
      selectedItemId: null,
      // Every operation call site is tagged, so an untagged failure is a bug here
      // rather than a known outcome; `connection` is the least misleading thing to
      // say about one, and its copy already asks the reader to check and retry.
      failure: error instanceof ChatFindFailureError ? error.failure : "connection",
    });
  }

  /** `rewindSeq` is the sequence number of the latest rewind applied to this history. */
  updateHistory(epoch: string | null, items: StreamItem[], rewindSeq: number | null) {
    const replaced = this.resultEpoch !== null && epoch !== null && epoch !== this.resultEpoch;
    // A page of older history can bring a rewind from before the search, which changes nothing.
    const rewound =
      rewindSeq !== this.rewindSeq &&
      rewindSeq !== null &&
      this.searchedSeq !== null &&
      rewindSeq > this.searchedSeq;
    if (this.pattern && (replaced || rewound)) {
      this.fail(new ChatFindFailureError("historyChanged"), this.searching.signal);
    }
    if (epoch !== this.epoch || rewindSeq !== this.rewindSeq) this.lookAhead.drop();
    this.epoch = epoch;
    this.rewindSeq = rewindSeq;
    this.items = items;
    this.uncounted = items.length;
    this.historyListeners.forEach((listener) => listener());
    if (!this.pattern) return;
    const rescan = this.scanned && this.counts.size > 0;
    const delay = rescan ? Math.max(RESCAN_DELAY_MS, this.scanMs * RESCAN_REST) : 0;
    this.scanTimer ??= setTimeout(this.scan, delay);
  }

  /** Asks the host when it has room; null when the search ended before that. */
  private async ask(terms: ChatFindTerms, signal: AbortSignal, cursor?: number) {
    const room = terms.anyAccent ? OPEN_QUESTIONS.fast : OPEN_QUESTIONS.slow;
    while (this.asking.size >= room) {
      await Promise.race(this.asking).catch(() => {});
      if (signal.aborted) return null;
    }
    const answer = this.operations.search(terms, cursor);
    this.asking.add(answer);
    try {
      return await answer;
    } finally {
      this.asking.delete(answer);
    }
  }

  /** Sends a question that still rests. */
  private readonly askNow = () => {
    if (this.askTimer === undefined) return;
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    void this.askHost(this.searching.signal);
  };
  private async askHost(signal: AbortSignal) {
    const terms = this.terms();
    try {
      let cursor: number | undefined;
      do {
        const page = await tagged("connection", this.ask(terms, signal, cursor));
        if (!page || signal.aborted) return;
        const known = this.resultEpoch ?? this.epoch;
        if (known !== null && page.epoch !== known) {
          throw new ChatFindFailureError("historyChanged");
        }
        this.resultEpoch = page.epoch;
        for (const { seq, role, count } of page.locations) {
          // COMPAT(timelineSearchCount): hosts before v0.9.0 send no count; remove after 2027-09-22.
          this.locations.push({ seq, anchorSeq: seq, role, count: this.stops(count ?? 1) });
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor === undefined) this.host = "done";
        this.update();
      } while (cursor !== undefined);
      // The reader may be on a loaded match since before the host named the ones around it.
      this.lookAheadSoon();
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ChatFindFailureError) || error.failure !== "connection") {
        this.fail(error, signal);
        return;
      }
      // The loaded messages can still be searched.
      this.host = "failed";
      this.publish({ failure: "connection" });
      this.update();
    }
  }

  private terms(): ChatFindTerms {
    return { text: this.state.query, anyAccent: this.state.anyAccent };
  }
  private stops(count: number): number {
    return this.operations.oneStopPerMessage ? Math.min(count, 1) : count;
  }
  private countIn(message: MessageItem): number {
    const known = this.counts.get(message.id);
    if (known?.text === message.text) return known.count;
    const count = this.pattern ? this.stops(countMessageMatches(message, this.pattern)) : 0;
    this.counts.set(message.id, { text: message.text, count });
    return count;
  }
  /** The place of a loaded message in the searched history; null for a row the host has not placed. */
  private placeOf(item: StreamItem): { message: MessageItem; location: Location } | null {
    if (!isMessageItem(item)) return null;
    const cursor = item.timelineCursor;
    // Offline, a chat from the cache may not know its epoch; its messages are on screen all the same.
    const epoch = this.resultEpoch ?? this.epoch;
    if (!cursor || (epoch !== null && cursor.epoch !== epoch)) return null;
    const { anchorSeq, seq } = cursor;
    return { message: item, location: { role: roleOf(item), anchorSeq, seq, count: 0 } };
  }

  /** Counts the newest message not counted yet. Null when none is left. */
  private countNext(): number | null {
    while (this.uncounted > 0) {
      this.uncounted -= 1;
      const place = this.placeOf(this.items[this.uncounted]!);
      if (place && this.counts.get(place.message.id)?.text !== place.message.text) {
        return this.countIn(place.message);
      }
    }
    this.scanned = true;
    return null;
  }
  private readonly scan = () => {
    clearTimeout(this.scanTimer);
    this.scanTimer = undefined;
    const start = performance.now();
    const wasScanned = this.scanned;
    let more = this.countNext() !== null;
    while (more) {
      this.scanMs = performance.now() - start;
      if (this.scanMs >= SCAN_SLICE_MS) break;
      more = this.countNext() !== null;
    }
    if (more) this.scanTimer = setTimeout(this.scan, 0);
    this.update();
    // The host may have named its matches before the loaded ones were counted.
    if (this.scanned && !wasScanned) this.lookAheadSoon();
  };

  /** Lists the loaded messages that match, and the host's locations of messages not loaded. */
  private listMatches() {
    const loaded: Match[] = [];
    const byRole: Record<Role, Match[]> = { user: [], assistant: [] };
    for (const item of this.items) {
      const place = this.placeOf(item);
      if (!place) continue;
      const count = this.counts.get(item.id)?.count ?? 0;
      const match = { ...place.location, id: item.id, count };
      loaded.push(match);
      byRole[match.role].push(match);
    }
    const missing: Match[] = [];
    const at: Record<Role, number> = { user: 0, assistant: 0 };
    for (const location of this.locations) {
      const messages = byRole[location.role];
      while ((messages[at[location.role]]?.seq ?? Infinity) < location.seq) at[location.role] += 1;
      const message = messages[at[location.role]];
      if (!message || !isSameMessage(message, location)) missing.push({ ...location, id: null });
      // The host's count stands in until the message is counted here.
      else if (!this.counts.has(message.id!)) message.count += location.count;
    }
    this.matches = [];
    let next = 0;
    for (const match of loaded) {
      while (next < missing.length && missing[next]!.seq < match.anchorSeq) {
        this.matches.push(missing[next]!);
        next += 1;
      }
      if (match.count) this.matches.push(match);
    }
    this.matches.push(...missing.slice(next));
    this.matches.reverse();
  }

  /** Where the current match is in the list, or would be when it no longer matches. */
  private currentPlace(current: Current): { index: number; listed: boolean } {
    const index = this.matches.findIndex((match) => isSameMessage(match, current));
    if (index >= 0) return { index, listed: true };
    const older = this.matches.findIndex((match) => match.seq < current.anchorSeq);
    return { index: older < 0 ? this.matches.length : older, listed: false };
  }
  private progress(): ChatFindProgress {
    const count = this.matches.reduce((sum, match) => sum + match.count, 0);
    const complete = this.scanned && this.host === "done";
    const { current } = this;
    if (!current) return { occurrence: 0, count, complete };
    const { index, listed } = this.currentPlace(current);
    let occurrence = this.matches.slice(0, index).reduce((sum, match) => sum + match.count, 0);
    if (listed && current.occurrence !== LAST) {
      occurrence += Math.max(0, this.matches[index]!.count - 1 - current.occurrence);
    }
    return { occurrence: Math.min(occurrence, Math.max(0, count - 1)), count, complete };
  }

  /** Takes in what was found since the last time, and picks the first match when there is none. */
  private update() {
    this.listMatches();
    this.publish(this.progress());
    if (this.started) {
      this.resume();
      return;
    }
    const searched = this.scanned && this.host !== "asking";
    // A loaded match needs no wait, even when the host knows a newer one.
    const left = this.matches.filter(({ id }) => id === null || !this.undisplayed.has(id));
    const first = left.find((match) => match.id) ?? (searched ? left[0] : null);
    if (first) {
      void this.show(first, LAST, "older");
    } else if (searched) {
      if (this.host === "failed") {
        this.fail(new ChatFindFailureError("connection"), this.searching.signal);
        return;
      }
      this.started = true;
      this.publish({ phase: "ready" });
    }
  }

  /** Typing on keeps the reader at the match on screen while its message still matches. */
  private stayOn(messageId: string, occurrence: number) {
    const item = this.items.find((candidate) => candidate.id === messageId);
    const place = item && this.placeOf(item);
    if (!place || !this.countIn(place.message)) return;
    this.listMatches();
    void this.show({ ...place.location, id: messageId }, occurrence, "older");
  }

  private move(direction: Direction) {
    if (!this.pattern) return;
    this.askNow();
    const { current } = this;
    if (!current) {
      const match = direction === "older" ? this.matches[0] : this.matches.at(-1);
      if (match) void this.show(match, LAST, direction);
      return;
    }
    // Enter right after typing asks for the first match, which is on its way.
    if (!this.shown) return;
    this.waiting = null;
    const { index, listed } = this.currentPlace(current);
    if (listed) {
      const match = this.matches[index]!;
      const from = current.occurrence === LAST ? match.count - 1 : current.occurrence;
      const occurrence = from + (direction === "older" ? -1 : 1);
      if (occurrence >= 0 && occurrence < match.count) {
        void this.show(match, occurrence, direction);
        return;
      }
    }
    this.goOn(direction);
  }
  /**
   * The match after the current one, starting over at the other end of the chat. Undefined while
   * one in between may still turn up.
   */
  private neighbor(direction: Direction): Match | undefined {
    const { index, listed } = this.currentPlace(this.current!);
    const known = this.scanned && this.host !== "asking";
    if (direction === "newer") {
      return this.matches[index - 1] ?? (known ? this.matches.at(-1) : undefined);
    }
    const older = this.matches[listed ? index + 1 : index];
    if (!older) return known ? this.matches[0] : undefined;
    // The host names the oldest ones first, so its later pages can hold a nearer one.
    const nearer = this.host === "asking" && this.locations.at(-1);
    return !older.id && nearer && nearer.seq < this.current!.anchorSeq ? undefined : older;
  }
  /** Goes to the match after the current one, as soon as it is known. */
  private goOn(direction: Direction) {
    this.waiting = direction;
    this.resume();
  }
  private resume() {
    const { waiting } = this;
    if (!waiting) return;
    const match = this.neighbor(waiting);
    if (match) {
      this.waiting = null;
      void this.show(match, waiting === "older" ? LAST : 0, waiting);
    } else if (this.stepping) {
      // The match before it reaches the screen first, and stays there during the wait.
    } else if (this.scanned && this.matches.length === 0) {
      // Nothing left is displayed; the host may still name more.
      this.waiting = null;
      this.operations.clear();
      this.current = null;
      this.started = false;
      this.publish({ phase: "searching", selectedItemId: null });
      this.update();
    } else {
      this.publish({ phase: "searching" });
    }
  }

  /** Shows a match, or the next one that turns out to be displayed. */
  private async show(match: Match, occurrence: number, direction: Direction) {
    this.step.abort();
    this.step = new AbortController();
    const { signal } = this.step;
    clearTimeout(this.lookAheadTimer);
    this.operations.clear();
    this.started = true;
    this.stepping = true;
    this.current = { ...match, occurrence };
    // The result set has begun: a history replaced from here on is a change under it.
    this.resultEpoch ??= this.epoch;
    try {
      const message = this.loadedMessage(match) ?? (await this.load(match, signal));
      if (signal.aborted) return;
      const displayed = await this.reveal(message, signal);
      if (signal.aborted) return;
      this.stepping = false;
      if (displayed) {
        this.lookAheadSoon();
        this.resume();
      } else {
        this.goOn(this.waiting ?? direction);
      }
    } catch (error) {
      this.fail(error, signal);
    }
  }
  /** Resolves to false when the message does not display the words after all. */
  private async reveal(message: MessageItem, signal: AbortSignal): Promise<boolean> {
    const current = this.current!;
    const estimate = this.countIn(message);
    this.listMatches();
    if (!estimate) return false;
    this.publish({ phase: "revealing", selectedItemId: message.id, ...this.progress() });
    const shown = await tagged(
      "reveal",
      this.operations.reveal(message.id, this.terms(), current.occurrence, signal),
    );
    if (signal.aborted) return false;
    this.counts.set(message.id, { text: message.text, count: shown.count });
    this.listMatches();
    if (!shown.count) {
      this.undisplayed.add(message.id);
      return false;
    }
    current.occurrence = shown.occurrence;
    current.id = message.id;
    this.shown = true;
    this.publish({ phase: "ready", ...this.progress() });
    return true;
  }

  private loadedMessage(location: Location): MessageItem | null {
    for (const item of this.items) {
      const place = this.placeOf(item);
      if (place && isSameMessage(place.location, location)) return place.message;
    }
    return null;
  }
  private async load(location: Location, signal: AbortSignal): Promise<MessageItem> {
    const showPage = this.lookAhead.take(location.seq);
    if (!showPage) this.publish({ phase: "loading", ...this.progress() });
    const loaded = showPage?.() ?? this.operations.load(this.resultEpoch!, location.seq);
    await tagged("connection", loaded);
    return this.waitForMessage(location, signal);
  }
  /** A loaded page reaches this model with the next render. */
  private waitForMessage(location: Location, signal: AbortSignal): Promise<MessageItem> {
    return new Promise((resolve, reject) => {
      const finish = (message: MessageItem | null) => {
        clearTimeout(timeout);
        this.historyListeners.delete(check);
        signal.removeEventListener("abort", stop);
        if (message) resolve(message);
        else reject(new ChatFindFailureError("reveal"));
      };
      const check = () => {
        const message = this.loadedMessage(location);
        if (message) finish(message);
      };
      const stop = () => finish(null);
      const timeout = setTimeout(stop, LOAD_DEADLINE_MS);
      this.historyListeners.add(check);
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      else check();
    });
  }

  /**
   * Reads the pages the next press may need: one further up and one further down. The press down
   * from the newest match goes to the oldest one.
   */
  private lookAheadSoon() {
    clearTimeout(this.lookAheadTimer);
    this.lookAheadTimer = setTimeout(() => {
      const { current, resultEpoch } = this;
      if (!current || !resultEpoch || this.state.phase !== "ready") return;
      const { index } = this.currentPlace(current);
      const missing = (match: Match) => !match.id && !this.loadedMessage(match);
      const older = this.matches.slice(index + 1, index + 1 + LOOK_AHEAD_REACH).find(missing);
      const newer = this.matches.slice(Math.max(0, index - 1), index).find(missing);
      const seqs = [older, newer].flatMap((match) => (match ? [match.seq] : []));
      const oldest = this.state.complete ? this.matches.at(-1) : undefined;
      const far = oldest && missing(oldest) && !seqs.includes(oldest.seq) ? oldest.seq : null;
      // Once read it stays, so a search reads it one time however the reader steps.
      const kept = far !== null && this.lookAhead.has(far);
      void this.lookAhead.keep(resultEpoch, kept ? [...seqs, far] : seqs);
      if (far === null || kept || index > 0) return;
      this.lookAheadTimer = setTimeout(
        () => void this.lookAhead.keep(resultEpoch, [...seqs, far]),
        OLDEST_AHEAD_DELAY_MS,
      );
    }, LOOK_AHEAD_DELAY_MS);
  }

  /**
   * Shows one match the host already found, such as a search result's message, without
   * opening find: the message is loaded if it has to be, revealed, and `query` marked in it.
   * The mark stays until `close`.
   */
  readonly land = (target: { query: string; epoch: string; seq: number; role: Role }) => {
    this.reset();
    this.resultEpoch = target.epoch;
    this.publish({
      ...NOTHING_FOUND,
      open: false,
      query: target.query,
      // The words are the text the message search found, accents included.
      anyAccent: false,
      phase: "loading",
      failure: null,
    });
    const { signal } = this.searching;
    const { seq, role } = target;
    this.landOn({ seq, anchorSeq: seq, role, count: 1 }, signal).catch((error: unknown) =>
      this.fail(error, signal),
    );
  };
  private async landOn(location: Location, signal: AbortSignal) {
    const message = this.loadedMessage(location) ?? (await this.load(location, signal));
    if (signal.aborted) return;
    this.publish({ phase: "revealing", selectedItemId: message.id });
    const shown = await tagged(
      "reveal",
      this.operations.reveal(message.id, this.terms(), 0, signal),
    );
    if (signal.aborted) return;
    if (shown.count) {
      this.publish({ phase: "ready", ...shown, complete: true });
      return;
    }
    this.operations.clear();
    this.publish({ ...NOTHING_FOUND, phase: "ready" });
  }
}
