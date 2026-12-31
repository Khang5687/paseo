import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  oneof,
  record as shape,
  constant,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StreamItem } from "@/types/stream";
import type { ShowPage } from "./look-ahead";
import { ChatFindModel } from "./model";
import type { ChatFindTerms } from "./types";

type Role = "user" | "assistant";
interface Word {
  word: string;
  style: "plain" | "bold" | "code" | "link";
}
interface Message {
  role: Role;
  /** Paragraphs of words. */
  text: Word[][];
}
interface Placed extends Message {
  id: string;
  anchorSeq: number;
  seq: number;
}

const SOURCE: Record<Word["style"], (word: string) => string> = {
  plain: (word) => word,
  bold: (word) => `**${word}**`,
  code: (word) => `\`${word}\``,
  link: (word) => `[${word}](https://abc.example)`,
};
function source(message: Message): string {
  return message.text
    .map((words) => words.map(({ word, style }) => SOURCE[style](word)).join(" "))
    .join("\n\n");
}
function shownBlocks(message: Message): string[] {
  if (message.role === "user") return [source(message)];
  return message.text.map((words) => words.map(({ word }) => word).join(" "));
}

/** The rules of a match, written without the matcher the model uses. */
function occurrences(message: Message, { text, anyAccent }: ChatFindTerms): number {
  const plain = anyAccent && !/[^ -~]/.test(text);
  const read = (value: string) => {
    const lower = value.toLowerCase().trim().replace(/\s+/g, " ");
    return plain ? lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "") : lower;
  };
  const query = read(text);
  if (!query) return 0;
  return shownBlocks(message).reduce((sum, block) => sum + read(block).split(query).length - 1, 0);
}

interface Pending {
  kind: "search" | "load" | "ahead" | "reveal";
  finish(): void;
}

interface Landing {
  seq: number;
  occurrence: number;
}

/** One chat: the host knows all of it, the app has some messages loaded. */
class Chat {
  readonly messages: Placed[] = [];
  readonly pending: Pending[] = [];
  readonly reveals: string[] = [];
  loads = 0;
  /**
   * Pages loaded, or shown after they were read ahead, while the reader was reading. A load they
   * asked for may still arrive after they typed on.
   */
  uninvited = 0;
  query = "";
  /** The reader typed or pressed, and the match they asked for is not on screen yet. */
  private waiting = false;
  /** The match on screen, and the presses since it got there. */
  private landed: Landing | null = null;
  private presses: boolean[] = [];
  private lastReveal: Landing | null = null;
  /** The host has named every match of the query. */
  private named = false;
  private typed = 0;
  /** Steps that started over at the other end while the host was still reading. */
  earlyWraps = 0;
  private readonly loaded = new Set<string>();
  /** The loaded messages the model has been told about. */
  private rendered = new Set<string>();
  private lastSeq = 0;
  readonly model: ChatFindModel;

  constructor(
    private readonly options: { anyAccent: boolean; pageSize: number; reach: number },
    messages: (Message & { loaded: boolean })[],
  ) {
    for (const message of messages) this.append(message, message.loaded);
    this.model = new ChatFindModel({
      anyAccent: () => options.anyAccent,
      leaveForMatch() {},
      search: (terms, cursor = 0) => {
        if (!terms.text) {
          // Opening find warms up a host that is made for it, and does not mind a failure.
          expect(options.anyAccent).toBe(true);
          return Promise.reject(new Error("Host disconnected"));
        }
        expect(terms).toEqual(this.terms());
        const asking = this.pending.filter(({ kind }) => kind === "search");
        // An older host reads the whole chat for each of these.
        if (!options.anyAccent) expect(asking).toEqual([]);
        const found = this.messages.flatMap((message) => {
          const count = occurrences(message, terms);
          return count && message.seq > cursor
            ? [{ seq: message.seq, role: message.role, count }]
            : [];
        });
        const locations = found.slice(0, options.pageSize);
        const nextCursor = found.length > locations.length ? locations.at(-1)!.seq : null;
        const { typed } = this;
        return this.answer("search", () => {
          if (typed === this.typed) this.named = nextCursor === null;
          return {
            agentId: "agent",
            requestId: "request",
            epoch: "epoch",
            locations,
            nextCursor,
            error: null,
          };
        });
      },
      load: async (_epoch, seq) => {
        this.loads += 1;
        if (!this.waiting) this.uninvited += 1;
        const showPage = await this.answer("load", () => this.page(seq));
        await showPage();
      },
      readAhead: (_epoch, seq) =>
        this.answer("ahead", () => {
          const showPage = this.page(seq);
          return () => {
            if (!this.waiting) this.uninvited += 1;
            return showPage();
          };
        }),
      reveal: (id, terms, occurrence, signal) => {
        const message = this.messages.find((candidate) => candidate.id === id)!;
        // Nothing of an older query is ever shown.
        expect(terms).toEqual(this.terms());
        expect(occurrences(message, terms)).toBeGreaterThan(0);
        expect(this.rendered.has(id)).toBe(true);
        this.reveals.push(id);
        return this.answer("reveal", () => {
          if (signal.aborted) throw new Error("Search cancelled");
          const count = occurrences(message, terms);
          const last = count - 1;
          const at = occurrence < 0 ? last : Math.min(occurrence, last);
          this.lastReveal = { seq: message.anchorSeq, occurrence: at };
          return { count, occurrence: at };
        });
      },
      clear() {},
    });
    let phase = this.model.getSnapshot().phase;
    this.model.subscribe(() => {
      const { selectedItemId, query, phase: now } = this.model.getSnapshot();
      if (now === "ready" && phase !== "ready") this.waiting = false;
      if (now === "ready" && phase === "revealing") this.land();
      // The press waits for the host, with the last match on screen.
      if (now === "searching" && phase === "ready") this.waiting = true;
      phase = now;
      if (selectedItemId === null || query !== this.query) return;
      expect(occurrences(this.message(selectedItemId), this.terms())).toBeGreaterThan(0);
    });
    this.render();
    this.model.open();
  }

  terms(): ChatFindTerms {
    return { text: this.query, anyAccent: this.options.anyAccent };
  }
  private land() {
    const to = this.lastReveal!;
    const from = this.landed;
    if (from && this.presses.length === 1) {
      const [older] = this.presses;
      const distance = to.seq - from.seq || to.occurrence - from.occurrence;
      if (!this.named && (older ? distance >= 0 : distance <= 0)) this.earlyWraps += 1;
    }
    this.landed = to;
    // A press on the way to this match may still wait for the one after it.
    this.presses = this.presses.slice(1);
  }
  private page(seq: number): ShowPage {
    const at = this.messages.findIndex((message) => message.seq >= seq);
    const { reach } = this.options;
    const window = [
      ...this.messages.slice(Math.max(0, at - reach), at + reach),
      this.messages[at]!,
    ];
    return async () => {
      for (const message of window) this.loaded.add(message.id);
      // The page reaches the model with the next render.
      setTimeout(() => this.render(), 5);
    };
  }
  private message(id: string): Placed {
    return this.messages.find((message) => message.id === id)!;
  }
  private answer<T>(kind: Pending["kind"], result: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      this.pending.push({
        kind,
        finish: () => {
          try {
            resolve(result());
          } catch (error) {
            reject(error as Error);
          }
        },
      });
    });
  }
  private render() {
    this.rendered = new Set(this.loaded);
    const items = this.messages
      .filter(({ id }) => this.loaded.has(id))
      .map(
        (message): StreamItem => ({
          kind: `${message.role}_message`,
          id: message.id,
          text: source(message),
          timestamp: new Date(0),
          timelineCursor: { epoch: "epoch", seq: message.seq, anchorSeq: message.anchorSeq },
        }),
      );
    this.model.updateHistory("epoch", items, null);
  }
  private append(message: Message, loaded: boolean) {
    const anchorSeq = this.lastSeq + 2;
    this.lastSeq = anchorSeq + 1;
    const id = `m${this.messages.length}`;
    this.messages.push({ ...message, id, anchorSeq, seq: this.lastSeq });
    if (loaded) this.loaded.add(id);
  }

  receive(message: Message) {
    this.append(message, true);
    this.render();
  }
  grow(words: Word[]) {
    const last = this.messages.at(-1);
    if (last?.role !== "assistant" || !this.loaded.has(last.id)) return;
    this.lastSeq += 1;
    this.messages[this.messages.length - 1] = {
      ...last,
      text: [...last.text, words],
      seq: this.lastSeq,
    };
    this.render();
  }
  step(older: boolean) {
    this.waiting = true;
    if (this.landed) this.presses.push(older);
    if (older) this.model.next();
    else this.model.previous();
  }
  async type(query: string) {
    this.waiting = true;
    const loads = this.loads;
    const reveals = this.reveals.length;
    this.landed = null;
    this.presses = [];
    this.named = false;
    this.typed += 1;
    this.query = query;
    this.model.setQuery(query);
    const matching = this.messages.filter((message) => occurrences(message, this.terms()));
    const loaded = matching.filter(({ id }) => this.rendered.has(id));
    // Nobody answers; only the search here gets its turns.
    await vi.advanceTimersByTimeAsync(this.messages.length);
    if (loaded.length > 0) {
      expect(this.loads).toBe(loads);
      expect(this.reveals.length).toBe(reveals + 1);
      expect(loaded.map(({ id }) => id)).toContain(this.model.getSnapshot().selectedItemId);
    }
  }
  async finish(index: number) {
    const [done] = this.pending.splice(index % this.pending.length, 1);
    const { selectedItemId: before, phase } = this.model.getSnapshot();
    done?.finish();
    await vi.advanceTimersByTimeAsync(0);
    // The host's answer never moves the reader, unless they pressed and wait for it.
    if (done?.kind === "search" && before !== null && phase !== "searching") {
      expect(this.model.getSnapshot().selectedItemId).toBe(before);
    }
  }
  /** Everything gets done but the host's search. */
  async settleWithoutHost() {
    for (let round = 0; round < 3; round += 1) {
      for (let at = this.pending.length - 1; at >= 0; at -= 1) {
        if (this.pending[at] && this.pending[at].kind !== "search") await this.finish(at);
      }
      await vi.advanceTimersByTimeAsync(400);
    }
  }
  async settle() {
    for (let round = 0, quiet = 0; round < 500; round += 1) {
      while (this.pending.length > 0) await this.finish(0);
      await vi.advanceTimersByTimeAsync(400);
      quiet = this.pending.length === 0 ? quiet + 1 : 0;
      if (quiet === 2) return;
    }
    throw new Error("The search never settles");
  }

  /** Every match of the chat, newest first. */
  all(): string[] {
    return this.messages
      .flatMap((message) => {
        const length = occurrences(message, this.terms());
        return Array.from({ length }, (_, at) => `${message.id}#${at}`);
      })
      .toReversed();
  }
  /** The match the widget names, read from the position it shows. */
  at(): string | undefined {
    const { selectedItemId, occurrence } = this.model.getSnapshot();
    const match = this.all()[occurrence];
    expect(match?.split("#")[0]).toBe(selectedItemId);
    return match;
  }
}

const word = shape({
  word: constantFrom("ab", "abc", "Cab", "ấb", "xy"),
  style: constantFrom<Word["style"]>("plain", "bold", "code", "link"),
});
const words = array(word, { minLength: 1, maxLength: 3 });
const content = {
  role: constantFrom<Role>("user", "assistant"),
  text: array(words, { minLength: 1, maxLength: 2 }),
};
const message = shape(content);
const query = constantFrom("a", "ab", "abc", "ấb", "ab  xy", "xy", "zz", " ");
const event = oneof(
  { weight: 3, arbitrary: shape({ do: constant("type" as const), query }) },
  { weight: 6, arbitrary: shape({ do: constant("finish" as const), index: nat(5) }) },
  { weight: 3, arbitrary: shape({ do: constant("wait" as const), ms: nat(400) }) },
  { weight: 3, arbitrary: shape({ do: constant("step" as const), older: boolean() }) },
  { weight: 2, arbitrary: shape({ do: constant("receive" as const), message }) },
  { weight: 2, arbitrary: shape({ do: constant("grow" as const), words }) },
);
const searches = shape({
  host: shape({
    anyAccent: boolean(),
    pageSize: integer({ min: 1, max: 4 }),
    reach: integer({ min: 0, max: 2 }),
  }),
  messages: array(shape({ ...content, loaded: boolean() }), { maxLength: 8 }),
  events: array(event, { maxLength: 14 }),
  last: constantFrom("a", "ab", "abc", "ấb", "ab xy", "zz"),
  /** Steps, older or newer, before the host answers the last query. */
  early: array(boolean(), { maxLength: 4 }),
});

let clock = 0;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // A slow phone: a few messages use up a turn.
  vi.spyOn(performance, "now").mockImplementation(() => (clock += 3));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("rule: stepping visits every match once, newest first, whatever is loaded and whenever the host answers", async () => {
  await assertProperty(
    asyncProperty(searches, async ({ host, messages, events, last, early }) => {
      const chat = new Chat(host, messages);
      try {
        for (const step of events) {
          if (step.do === "type") await chat.type(step.query);
          else if (step.do === "finish") await chat.finish(step.index);
          else if (step.do === "wait") await vi.advanceTimersByTimeAsync(step.ms);
          else if (step.do === "receive") chat.receive(step.message);
          else if (step.do === "grow") chat.grow(step.words);
          else chat.step(step.older);
        }
        await chat.type(last);
        await chat.settleWithoutHost();
        for (const older of early) {
          chat.step(older);
          await chat.settleWithoutHost();
        }
        await chat.settle();

        const all = chat.all();
        expect(chat.model.getSnapshot()).toMatchObject({
          phase: "ready",
          count: all.length,
          complete: true,
          failure: null,
        });
        if (all.length === 0) {
          expect(chat.model.getSnapshot().selectedItemId).toBeNull();
          return;
        }
        let at = all.indexOf(chat.at()!);
        if (at === 0) {
          // The reader rests at the newest match, so the page of the oldest was read already.
          await vi.advanceTimersByTimeAsync(1000);
          await chat.settle();
          const { loads } = chat;
          chat.step(false);
          await chat.settle();
          expect(chat.loads).toBe(loads);
          at = all.length - 1;
          expect(chat.at()).toBe(all[at]);
        }
        for (let step = 0; step <= all.length; step += 1) {
          const { loads } = chat;
          chat.step(true);
          at = (at + 1) % all.length;
          await chat.settle();
          // The reader rested on the last match, so the page of this one was read already.
          if (at > 0) expect(chat.loads).toBe(loads);
          expect(chat.at()).toBe(all[at]);
          expect(chat.model.getSnapshot()).toMatchObject({ occurrence: at, count: all.length });
        }
        chat.step(false);
        await chat.settle();
        expect(chat.at()).toBe(all.at(at - 1));
        expect(chat.uninvited).toBe(0);
        expect(chat.earlyWraps).toBe(0);
      } finally {
        chat.model.close();
        vi.clearAllTimers();
      }
    }),
  );
});
