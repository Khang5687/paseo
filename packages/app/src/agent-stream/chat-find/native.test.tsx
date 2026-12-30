/**
 * @vitest-environment jsdom
 */
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  nat,
  record as shape,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import type * as HostFeatures from "@/runtime/host-features";
import { applySkinSurfaces } from "@/skins/apply-surfaces";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
// The phone's and iPad's chat find; the bare folder resolves to the web one here.
// @ts-expect-error TS5097: the extension picks the native file
import { ChatFind, ChatFindExpansion } from "./index.tsx";
import { openChatFind } from "./request";
// @ts-expect-error TS5097: the extension picks the native file
import { matchDepth } from "./viewport.ts";

const host = vi.hoisted(() => ({
  anyAccent: false,
  search: null as ((query: string) => unknown) | null,
  load: null as (() => void) | null,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      searchAgentTimeline: async ({ query }: { query: string }) => host.search?.(query),
    }),
    fetchAgentTimeline: async () => host.load?.(),
    readAgentTimelineAhead: async () => async () => host.load?.(),
  }),
}));
vi.mock("@/runtime/host-features", async (original) => ({
  ...(await original<typeof HostFeatures>()),
  selectHostFeature: () => host.anyAccent,
}));
// Bare imports resolve to the web files here; these are the phone's.
// @ts-expect-error TS5097: the extension picks the native file
vi.mock("./viewport", () => import("./viewport.ts"));
// @ts-expect-error TS5097: the extension picks the native file
vi.mock("./landing", () => import("./landing.ts"));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: () => "" }));

const CHAT = { serverId: "host", agentId: "agent" };
const alwaysLoaded = () => true;
const noop = () => {};
const byLabel = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]:not([role="status"])`);

/** One chat on a phone. Only its newest messages are loaded; the host knows them all. */
class Phone {
  readonly landedOn: string[] = [];
  /** How far down its message find last put the words, 0 to 1. */
  depth = 0;
  private readonly container = document.createElement("div");
  private readonly root: Root = createRoot(this.container);
  private readonly items: StreamItem[];
  private readonly viewport = createRef<StreamViewportHandle | null>();
  private firstLoaded: number;

  constructor(
    private readonly texts: string[],
    loaded: number,
    anyAccent = true,
  ) {
    host.anyAccent = anyAccent;
    this.items = texts.map((text, seq) => ({
      kind: "user_message",
      id: `m${seq}`,
      text,
      timestamp: new Date(0),
      timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
    }));
    this.firstLoaded = Math.max(0, texts.length - loaded);
    this.viewport.current = {
      showMatch: (match) => {
        if (!match) return;
        this.landedOn.push(match.messageId);
        this.depth = match.depth;
      },
    } satisfies Partial<StreamViewportHandle> as unknown as StreamViewportHandle;
    host.search = (query) => ({
      ...CHAT,
      requestId: "request",
      epoch: "epoch",
      // The host counts words; on a phone a message is one stop.
      locations: this.holding(query).map((seq) => ({ seq, role: "user", count: 3 })),
      nextCursor: null,
      error: null,
    });
    host.load = () => {
      this.firstLoaded = 0;
      this.render();
    };
    document.body.append(this.container);
    act(() => this.render());
  }

  /** The messages that hold the words, newest first. */
  steps(query: string): number[] {
    return this.holding(query).toReversed();
  }
  private holding(query: string): number[] {
    return this.texts.flatMap((text, seq) => (text.includes(query) ? [seq] : []));
  }

  async chooseFindInTheMenu() {
    await this.settle(() => openChatFind(CHAT));
  }

  async type(query: string) {
    const input = this.input();
    await this.settle(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async press(label: string) {
    await this.settle(() => byLabel(label)!.click());
  }

  input(): HTMLInputElement | null {
    return document.querySelector<HTMLInputElement>('input[aria-label="Find in this chat"]');
  }

  position(): string | null | undefined {
    return document.querySelector('[role="status"]')?.textContent;
  }

  /** The message drawn with its words marked. */
  marked(): string | undefined {
    return document.querySelector("[data-mark]")?.id;
  }

  leave() {
    act(() => this.root.unmount());
    this.container.remove();
  }

  private async settle(run: () => void) {
    await act(async () => {
      run();
      // Longer than the wait before an older host is asked.
      await vi.advanceTimersByTimeAsync(260);
    });
  }

  private render() {
    const items = this.items.slice(this.firstLoaded);
    this.root.render(
      <CoreRegistriesProvider>
        <ChatFind
          {...CHAT}
          epoch="epoch"
          rewindSeq={null}
          items={items}
          viewportRef={this.viewport}
          revealLoadedMessage={alwaysLoaded}
          visibleMessageIds={new Set(items.map((item) => item.id))}
          onLeaveForMatch={noop}
          bottomInset={16}
        >
          {items.map((item) => (
            <ChatFindExpansion key={item.id} messageId={item.id}>
              {(_full, mark) => <p id={item.id} data-mark={mark?.text} />}
            </ChatFindExpansion>
          ))}
        </ChatFind>
      </CoreRegistriesProvider>,
    );
  }
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
void i18n;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "Date"] });
});
afterEach(() => vi.useRealTimers());

const word = constantFrom("lỗi", "deploy", "a.b", "🚨", "[x]", "\\");
const chats = shape({
  messages: array(array(word, { maxLength: 3 }), { minLength: 1, maxLength: 4 }),
  loaded: nat({ max: 4 }),
  anyAccent: boolean(),
  query: word,
});

it("rule: on a phone, Find in this chat steps up through every message that holds the words", async () => {
  await assertProperty(
    asyncProperty(chats, async ({ messages, loaded, anyAccent, query }) => {
      const phone = new Phone(
        messages.map((words) => `Text ${words.join(" ")}.`),
        loaded,
        anyAccent,
      );
      try {
        await phone.chooseFindInTheMenu();
        expect(phone.input()).not.toBeNull();
        await phone.type(query);
        const steps = phone.steps(query);
        if (steps.length === 0) {
          expect(phone.position()).toBe("No matches");
          return;
        }
        // One lap, and one step more, which starts over.
        for (const [step, seq] of [...steps, steps[0]!].entries()) {
          if (step > 0) await phone.press("Next match");
          expect(phone.position()).toBe(`${(step % steps.length) + 1} of ${steps.length}`);
          expect(phone.landedOn.at(-1)).toBe(`m${seq}`);
          expect(phone.marked()).toBe(`m${seq}`);
        }
        await phone.press("Close Find");
        expect(phone.input()).toBeNull();
        expect(phone.marked()).toBeUndefined();
      } finally {
        phone.leave();
      }
    }),
    // Each run renders a chat and types in it.
    { numRuns: 40 },
  );
});

it("starts at the newest message and goes up to one that is not loaded yet, and back", async () => {
  const phone = new Phone(["the desk ticket", "nothing here", "the desk again"], 1);
  await phone.chooseFindInTheMenu();
  await phone.type("desk");
  expect(phone.position()).toBe("1 of 2");
  expect(phone.landedOn).toEqual(["m2"]);
  await phone.press("Next match");
  expect(phone.position()).toBe("2 of 2");
  expect(phone.landedOn).toEqual(["m2", "m0"]);
  await phone.press("Previous match");
  expect(phone.position()).toBe("1 of 2");
  expect(phone.landedOn).toEqual(["m2", "m0", "m2"]);
  phone.leave();
});

it("tells the chat how far down a long message the words are", () => {
  const lines = Array.from({ length: 100 }, (_, index) => `line ${index}`);
  const text = lines.join("\n");
  const terms = { text: "line 80", anyAccent: true };
  expect(matchDepth(text, terms)).toBeCloseTo(0.8, 1);
  expect(matchDepth(text, { ...terms, text: "line 0" })).toBeLessThan(0.01);
  expect(matchDepth(text, { ...terms, text: "nowhere" })).toBe(0);
  // One paragraph wraps over many lines.
  expect(
    matchDepth(`${"word ".repeat(900)}desk ${"word ".repeat(100)}`, { ...terms, text: "desk" }),
  ).toBeCloseTo(0.9, 1);
});

it("lands on the words far down a long message", async () => {
  const lines = Array.from({ length: 100 }, (_, index) => `line ${index}`);
  const phone = new Phone([lines.join("\n")], 1);
  await phone.chooseFindInTheMenu();
  await phone.type("line 80");
  expect(phone.landedOn).toEqual(["m0"]);
  expect(phone.depth).toBeCloseTo(0.8, 1);
  phone.leave();
});

it("never looks for words below their message, also in a link's long address", () => {
  const text = `${"short\n\n".repeat(30)}[here](https://example.com/${"a".repeat(600)}/desk)`;
  expect(matchDepth(text, { text: "desk", anyAccent: true })).toBe(1);
});

it("counts what the styles draw higher or lower than a line of text", () => {
  // On a phone: 22 points a line, 39 a table row, 12 between blocks, 12 above and below code.
  const table = ["| a | b |", "|---|---|", ...Array.from({ length: 9 }, () => "| 1 | 2 |")];
  const code = [
    "```ts",
    ...Array.from({ length: 10 }, () => `const a = "${"x".repeat(90)}";`),
    "```",
  ];
  const text = `${table.join("\n")}\n\ndesk\n\n${code.join("\n")}`;
  const above = 10 * 39 + 12;
  const height = above + 22 + 12 + 12 + 10 * 22 + 12;
  expect(matchDepth(text, { text: "desk", anyAccent: true }) * height).toBeCloseTo(above, -1.5);
});

it("leaves the field when it closes, so the phone puts its keyboard away", async () => {
  const phone = new Phone(["the desk ticket"], 1);
  await phone.chooseFindInTheMenu();
  const left = vi.fn();
  phone.input()!.addEventListener("blur", left);
  await phone.press("Close Find");
  expect(left).toHaveBeenCalledOnce();
  expect(phone.input()).toBeNull();
  phone.leave();
});

it("covers the chat under its bar while it is open, and no longer", async () => {
  const phone = new Phone(["the desk ticket"], 1);
  const cover = () => document.querySelector('[data-testid="chat-find-cover"]');
  expect(cover()).toBeNull();
  await phone.chooseFindInTheMenu();
  expect(cover()).not.toBeNull();
  await phone.press("Close Find");
  expect(cover()).toBeNull();
  phone.leave();
});

it("cuts the chat off above its bar over a background picture, and covers nothing", async () => {
  const phone = new Phone(["the desk ticket"], 1);
  const cutOff = () =>
    getComputedStyle(document.querySelector('[data-testid="chat-find-chat"]')!).marginBottom;
  act(() => applySkinSurfaces({ showBehindSidebar: true, showBehindContent: true }));
  expect(cutOff()).not.toBe("84px");
  await phone.chooseFindInTheMenu();
  expect(document.querySelector('[data-testid="chat-find-cover"]')).toBeNull();
  // The bar, the gap above it and the room under it.
  expect(cutOff()).toBe("84px");
  act(() => applySkinSurfaces(null));
  phone.leave();
});

it("points the up arrow at older messages", async () => {
  const phone = new Phone(["the desk ticket", "the desk again"], 2);
  await phone.chooseFindInTheMenu();
  await phone.type("desk");
  const arrows = Array.from(
    document.querySelectorAll('[aria-label="Next match"], [aria-label="Previous match"]'),
    (arrow) => arrow.querySelector("[data-icon]")?.getAttribute("data-icon"),
  );
  expect(arrows).toEqual(["ArrowUp", "ArrowDown"]);
  await phone.press("Next match");
  expect(phone.landedOn).toEqual(["m1", "m0"]);
  phone.leave();
});

it("says that a count may grow while an older host is still reading the chat", async () => {
  const phone = new Phone(["the desk ticket", "the desk again"], 1, false);
  host.search = () => new Promise(() => {});
  await phone.chooseFindInTheMenu();
  await phone.type("desk");
  expect(phone.position()).toBe("1 of 1+");
  expect(phone.marked()).toBe("m1");
  phone.leave();
});
