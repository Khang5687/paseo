/**
 * @vitest-environment jsdom
 */
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  nat,
  record as shape,
} from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
// The phone's and iPad's chat find; the bare folder resolves to the web one here.
// @ts-expect-error TS5097: the extension picks the native file
import { ChatFind, ChatFindExpansion } from "./index.tsx";
import { openChatFind } from "./request";

const host = vi.hoisted(() => ({
  search: null as ((query: string) => unknown) | null,
  load: null as (() => void) | null,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      searchAgentTimeline: async ({ query }: { query: string }) => host.search?.(query),
    }),
    fetchAgentTimeline: async () => host.load?.(),
  }),
}));
// Bare imports resolve to the web files here; these are the phone's.
// @ts-expect-error TS5097: the extension picks the native file
vi.mock("./viewport", () => import("./viewport.ts"));
// @ts-expect-error TS5097: the extension picks the native file
vi.mock("./landing", () => import("./landing.ts"));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: () => "" }));

const CHAT = { serverId: "host", agentId: "agent" };
const alwaysLoaded = () => true;
const byLabel = (label: string) =>
  document.querySelector<HTMLElement>(`[aria-label="${label}"]:not([role="status"])`);

/** One chat on a phone. Only its newest messages are loaded; the host knows them all. */
class Phone {
  readonly landedOn: string[] = [];
  private readonly container = document.createElement("div");
  private readonly root: Root = createRoot(this.container);
  private readonly items: StreamItem[];
  private readonly viewport = createRef<StreamViewportHandle | null>();
  private firstLoaded: number;

  constructor(
    private readonly texts: string[],
    loaded: number,
  ) {
    this.items = texts.map((text, seq) => ({
      kind: "assistant_message",
      id: `m${seq}`,
      text,
      timestamp: new Date(0),
      timelineCursor: { epoch: "epoch", seq, anchorSeq: seq },
    }));
    this.firstLoaded = Math.max(0, texts.length - loaded);
    this.viewport.current = {
      scrollToMessage: (id: string) => this.landedOn.push(id),
    } as unknown as StreamViewportHandle;
    host.search = (query) => ({
      ...CHAT,
      requestId: "request",
      epoch: "epoch",
      locations: this.holding(query).map((seq) => ({ seq, role: "assistant", count: 1 })),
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

  holding(query: string): number[] {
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
    return document.querySelector<HTMLInputElement>('input[aria-label="Find in pane"]');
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
      await vi.advanceTimersByTimeAsync(130);
    });
  }

  private render() {
    const items = this.items.slice(this.firstLoaded);
    this.root.render(
      <ChatFind
        {...CHAT}
        epoch="epoch"
        rewindSeq={null}
        items={items}
        viewportRef={this.viewport}
        revealLoadedMessage={alwaysLoaded}
        visibleMessageIds={new Set(items.map((item) => item.id))}
        bottomInset={16}
      >
        {items.map((item) => (
          <ChatFindExpansion key={item.id} messageId={item.id}>
            {(_full, mark) => <p id={item.id} data-mark={mark?.text} />}
          </ChatFindExpansion>
        ))}
      </ChatFind>,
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
  query: word,
});

it("rule: on a phone, Find in this chat steps through every message that holds the words", async () => {
  await assertProperty(
    asyncProperty(chats, async ({ messages, loaded, query }) => {
      const phone = new Phone(
        messages.map((words) => `Text ${words.join(" ")}.`),
        loaded,
      );
      try {
        await phone.chooseFindInTheMenu();
        expect(phone.input()).not.toBeNull();
        await phone.type(query);
        const holding = phone.holding(query);
        if (holding.length === 0) {
          expect(phone.position()).toBe("No matches");
          return;
        }
        // One lap, and one step more, which starts over.
        for (const [step, seq] of [...holding, holding[0]!].entries()) {
          if (step > 0) await phone.press("Next match");
          expect(phone.position()).toBe(`${(step % holding.length) + 1} of ${holding.length}`);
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

it("finds a word in a message that is not loaded yet, and steps back to the newest one", async () => {
  const phone = new Phone(["the desk ticket", "nothing here", "the desk again"], 1);
  await phone.chooseFindInTheMenu();
  await phone.type("desk");
  expect(phone.position()).toBe("1 of 2");
  expect(phone.landedOn).toEqual(["m0"]);
  await phone.press("Previous match");
  expect(phone.position()).toBe("2 of 2");
  expect(phone.landedOn).toEqual(["m0", "m2"]);
  phone.leave();
});
