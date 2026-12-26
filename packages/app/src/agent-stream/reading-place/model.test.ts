import {
  type AsyncCommand,
  assert as assertProperty,
  asyncModelRun,
  asyncProperty,
  boolean,
  commands,
  constant,
  constantFrom,
  nat,
  option,
  tuple,
} from "fast-check";
import { expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { ReadingPlace, type Place } from "./model";

/** Messages the app loads when it opens a chat anew. */
const PAGE = 4;

function message(seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id: `m${seq}`,
    text: `m${seq}`,
    timestamp: new Date(0),
    timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
  };
}

/** How the host connects to an app that has just started. */
type Connection = "at once" | "after the chat is drawn" | "lost while it loads";

/** One chat on one device. The device keeps `saved`; the rest is gone when the app closes. */
class App {
  /** The message at the top of the screen, or "end". */
  top: number | "end" = "end";
  private saved: Place | null = null;
  private loaded: number[] = [];
  private folded = new Set<number>();
  private place!: ReadingPlace;
  private isBack = false;
  private isConnected = true;
  private answer: Promise<unknown> = Promise.resolve();
  private changes = 0;

  constructor(private messages: number) {}

  /** `tapped` is the message he goes to in the moment after the chat is drawn. */
  async open(
    foldsOldMessages: boolean,
    connection: Connection = "at once",
    tapped: number | null = null,
  ) {
    this.top = "end";
    const all = Array.from({ length: this.messages }, (_, seq) => seq);
    this.loaded = all.slice(-PAGE);
    this.folded = new Set(foldsOldMessages ? all.slice(0, -1) : []);
    this.isBack = false;
    this.isConnected = connection !== "after the chat is drawn";
    let isLost = connection === "lost while it loads";
    this.place = new ReadingPlace({
      read: () => this.saved,
      save: (place) => {
        this.saved = place;
      },
      isConnected: () => this.isConnected,
      load: (place) => {
        if (isLost) this.isConnected = false;
        isLost = false;
        const answer = this.isConnected
          ? Promise.resolve(async () => {
              this.loaded = all.slice(Math.max(0, place.seq - 1));
              this.changes += 1;
              // The chat stands somewhere already, so the rows that come in push it away.
              if (this.isBack && this.top !== "end") this.top += 3;
            })
          : Promise.reject(new Error("The host is not connected"));
        this.answer = answer;
        return answer;
      },
      reveal: (id) => {
        this.folded.delete(Number(id.slice(1)));
        this.changes += 1;
      },
      isShown: (id) => !this.folded.has(Number(id.slice(1))),
      scrollTo: (id) => {
        this.top = Number(id.slice(1));
      },
    });
    this.draw();
    if (tapped !== null) this.goTo(tapped);
    await this.settle();
    if (this.isConnected) return;
    this.isConnected = true;
    this.draw();
    await this.settle();
  }

  private draw() {
    this.changes = 1;
    this.redraw();
  }

  /**
   * The view asks again only when its rows change: with the rows of a page, which it draws before
   * the load itself has settled, and after a turn opened.
   */
  private redraw() {
    while (this.changes > 0) {
      this.changes -= 1;
      this.change();
    }
  }

  private async settle() {
    // The place hears of the answer first, because it was the first to wait for it.
    await this.answer.catch(() => undefined);
    this.redraw();
    await Promise.resolve();
  }

  private goTo(target: number) {
    this.isBack = this.place.stop();
    this.scrollTo(target);
  }

  scrollTo(top: number | "end") {
    this.top = top;
    this.report();
  }

  receive() {
    const seq = this.messages;
    this.messages += 1;
    this.loaded.push(seq);
    this.change();
    this.report();
  }

  private change() {
    if (!this.isBack) this.isBack = this.place.open("epoch", this.loaded.map(message));
  }

  private report() {
    const isFollowingEnd = this.top === "end";
    const seq = this.top === "end" ? this.messages - 1 : this.top;
    this.place.report({ epoch: "epoch", seq }, isFollowingEnd);
  }
}

interface Reader {
  messages: number;
  at: number | "end";
}

function step(
  name: string,
  run: (reader: Reader, app: App) => void | Promise<void>,
): AsyncCommand<Reader, App> {
  return {
    check: () => true,
    run: async (reader, app) => {
      await run(reader, app);
      expect(app.top).toBe(reader.at);
    },
    toString: () => name,
  };
}

const steps = [
  nat({ max: 30 }).map((target) =>
    step(`he scrolls up to message ${target}`, (reader, app) => {
      reader.at = target % reader.messages;
      app.scrollTo(reader.at);
    }),
  ),
  constant(
    step("he scrolls to the end", (reader, app) => {
      reader.at = "end";
      app.scrollTo("end");
    }),
  ),
  constant(
    step("the agent writes", (reader, app) => {
      reader.messages += 1;
      app.receive();
    }),
  ),
  tuple(
    boolean(),
    constantFrom<Connection>("at once", "after the chat is drawn", "lost while it loads"),
    option(nat({ max: 30 })),
  ).map(([folds, connection, tap]) =>
    step(
      `the app opens again, connected ${connection}${folds ? ", old turns folded" : ""}${tap === null ? "" : `, and he taps message ${tap}`}`,
      (reader, app) => {
        const tapped = tap === null ? null : tap % reader.messages;
        if (tapped !== null) reader.at = tapped;
        return app.open(folds, connection, tapped);
      },
    ),
  ),
];

it("rule: a chat opens again at the message he was reading, at its end when he was there, or at the one he taps meanwhile", async () => {
  await assertProperty(
    asyncProperty(nat({ max: 20 }), commands(steps, { maxCommands: 20 }), async (extra, run) => {
      const messages = extra + 1;
      const app = new App(messages);
      await app.open(false);
      const model: Reader = { messages, at: "end" };
      await asyncModelRun(() => ({ model, real: app }), run);
    }),
  );
});

it("opens at answer 285 of 300 after a restart", async () => {
  const app = new App(300);
  await app.open(false);
  app.scrollTo(285);
  await app.open(false);
  expect(app.top).toBe(285);
});

it("stays where it is once the host has refused the place, also when a jump brings it along", async () => {
  const scrolled: string[] = [];
  const refusal = Promise.reject<never>(new Error("The host has no such page"));
  const place = new ReadingPlace({
    read: () => ({ epoch: "epoch", seq: 1 }),
    save: () => {},
    isConnected: () => true,
    load: () => refusal,
    reveal: () => {},
    isShown: () => true,
    scrollTo: (id) => scrolled.push(id),
  });
  expect(place.open("epoch", [message(8), message(9)])).toBe(false);
  await refusal.catch(() => undefined);
  expect(place.open("epoch", [message(0), message(1), message(8), message(9)])).toBe(true);
  expect(scrolled).toEqual([]);
});

it("opens at the end when the host numbered the history anew", () => {
  const scrolled: string[] = [];
  const place = new ReadingPlace({
    read: () => ({ epoch: "before", seq: 1 }),
    save: () => {},
    isConnected: () => true,
    load: async () => async () => {},
    reveal: () => {},
    isShown: () => true,
    scrollTo: (id) => scrolled.push(id),
  });
  expect(place.open("epoch", [message(0), message(1)])).toBe(true);
  expect(scrolled).toEqual([]);
});
