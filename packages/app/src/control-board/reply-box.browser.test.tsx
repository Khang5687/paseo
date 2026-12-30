import { array, assert as assertProperty, asyncProperty, constantFrom, record } from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { i18n } from "@/i18n/i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import {
  agentOf,
  BOARD_HOST,
  clearBoard,
  mountBoard,
  showChats,
  type MountedBoard,
  type TestChat,
} from "./board-testing";
import { setBoardView, useBoardPlace } from "./place-store";
import { saveBoardReply, setReplying, useBoardReplies } from "./reply-store";

// The reply box of a finished chat with his real keys, from the first letter to SEND.

let board: MountedBoard;

beforeAll(async () => {
  board = await mountBoard({ window: { width: 390, height: 844 } });
});
afterAll(() => board.unmount());

const CHATS: TestChat[] = ["one", "two"].map((id) => ({
  id,
  title: id,
  state: "ready",
  said: "Done.",
}));

beforeEach(() => {
  clearBoard();
  showChats(CHATS);
  for (const { id } of CHATS) setReplying(`${BOARD_HOST}:${id}`, true);
  setBoardView({ kind: "ready", filter: "all" });
});
afterEach(() => vi.restoreAllMocks());

function find<Part extends HTMLElement>(testId: string): Promise<Part> {
  return vi.waitFor(() => {
    const part = document.querySelector<Part>(`[data-testid='${testId}']`);
    if (!part) throw new Error(`No ${testId}`);
    return part;
  });
}

const replyBox = (chat: string) => find<HTMLTextAreaElement>(`board-ready-reply-text-${chat}`);

const waitingWords = () =>
  Object.values(useBoardReplies.getState().replies).map(({ text }) => text);

/** Every message the board sends, and what the host says to it. */
function watchMessages(answer: (text: string) => Promise<object>) {
  const client = getHostRuntimeStore().getClient(BOARD_HOST);
  if (!client) throw new Error("The host is not online");
  const sent: string[] = [];
  vi.spyOn(client, "sendAgentMessage").mockImplementation((_agent, text) => {
    sent.push(text);
    return answer(text);
  });
  return sent;
}

it("writes nothing into the box while he types, and keeps every letter", async () => {
  const box = await replyBox("one");
  await userEvent.click(box);
  // A word being put together, as Vietnamese is, breaks when the app writes into the box.
  const write = vi.spyOn(HTMLTextAreaElement.prototype, "value", "set");

  await userEvent.keyboard("  o");
  await userEvent.keyboard("{Backspace}");
  expect(box.value).toBe("  ");
  expect(waitingWords()).toEqual([]);
  await userEvent.keyboard("ok, go");

  expect(write).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(box);
  expect(box.value).toBe("  ok, go");
  expect(waitingWords()).toEqual(["  ok, go"]);
});

it("empties the box of a reply he takes out in the review", async () => {
  await userEvent.type(await replyBox("one"), "ok");

  (await find("board-send-review")).click();
  (await find("board-review-reply-one-take-out")).click();
  setBoardView({ kind: "ready", filter: "all" });

  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe(""));
  expect(waitingWords()).toEqual([]);
});

it("sends a reply once: it is gone after SEND", async () => {
  const sent = watchMessages(() => Promise.resolve({}));
  await userEvent.type(await replyBox("one"), "ok");
  (await find("board-send")).click();
  await vi.waitFor(() => expect(waitingWords()).toEqual([]));
  expect((await replyBox("one")).value).toBe("");

  await userEvent.type(await replyBox("two"), "go");
  (await find("board-send")).click();
  await vi.waitFor(() => expect(waitingWords()).toEqual([]));

  expect(sent).toEqual(["ok", "go"]);
});

it("keeps a reply that did not reach the chat, for the next SEND", async () => {
  const sent = watchMessages((text) =>
    text === "ok" ? Promise.reject(new Error("The host is gone")) : Promise.resolve({}),
  );
  await userEvent.type(await replyBox("one"), "ok");
  await userEvent.type(await replyBox("two"), "go");

  (await find("board-send")).click();

  await vi.waitFor(() => expect(waitingWords()).toEqual(["ok"]));
  expect((await replyBox("one")).value).toBe("ok");
  expect((await replyBox("two")).value).toBe("");
  expect(sent.toSorted()).toEqual(["go", "ok"]);
});

const query = (testId: string) => document.querySelector(`[data-testid='${testId}']`);

const leaveReply = (id: string, text: string) =>
  saveBoardReply({
    serverId: BOARD_HOST,
    workspaceId: id,
    agentId: agentOf(id),
    projectName: null,
    title: id,
    text,
  });

const PHONE = { width: 390, height: 844 };
const IN_SEND = ["here", "opened"];
const LEFT = ["archiving", "archived", "exited", "cleared", "exited but listed", "exited but open"];
const KEPT = array(
  record({
    text: constantFrom("ok", "Đổi màu nhé 🙂", "one\ntwo", "long ".repeat(200)),
    chat: constantFrom(...IN_SEND, ...LEFT),
  }),
  { minLength: 1, maxLength: 4 },
);

/** What the app holds of the agent he wrote to: after /exit or /clear, or only since he opened it. */
function agentsNow(id: string, chat: string): Pick<TestChat, "agent" | "before"> {
  if (chat === "here" || chat === "archiving") return { agent: agentOf(id) };
  if (chat === "cleared") return { agent: `new-${id}` };
  if (chat === "exited") return { agent: null };
  const from = chat === "exited but listed" ? "list" : "opened";
  return { agent: null, before: [{ id: agentOf(id), archived: chat !== "opened", from }] };
}

it("rule: SEND takes every reply but the ones whose chat is archived, and those stay on the board", async () => {
  const screens = constantFrom(PHONE, { width: 844, height: 390 }, { width: 1180, height: 820 });
  await assertProperty(
    asyncProperty(screens, KEPT, async (screen, kept) => {
      clearBoard();
      const sent = watchMessages(() => Promise.resolve({}));
      const replies = kept.map((reply, index) => ({ ...reply, id: `chat-${index}` }));
      const left = replies.filter(({ chat }) => LEFT.includes(chat));
      const going = replies.filter(({ chat }) => IN_SEND.includes(chat));
      showChats([
        { id: "asks", title: "Asks", state: "waiting", questions: [{}] },
        ...replies
          .filter(({ chat }) => chat !== "archived")
          .map(
            ({ id, chat }): TestChat =>
              Object.assign(agentsNow(id, chat), {
                id,
                title: id,
                state: "ready" as const,
                said: "Done.",
                archiving: chat === "archiving",
              }),
          ),
      ]);
      for (const { id, text } of replies) leaveReply(id, text);
      await board.resize(screen);

      const send = await find("board-send");
      await vi.waitFor(() => {
        for (const { id, chat } of replies) {
          expect(query(`board-left-reply-${id}`) !== null).toBe(LEFT.includes(chat));
        }
        expect(send.getAttribute("aria-disabled") === "true").toBe(going.length === 0);
      });
      for (const { id, text } of left) {
        expect((await find(`board-left-reply-${id}`)).textContent).toContain(text.trim());
      }
      if (going.length > 0) {
        expect((await find("board-send-review")).textContent).toMatch(
          new RegExp(`^${going.length} answers?`),
        );
        send.click();
        await vi.waitFor(() => expect(waitingWords()).toHaveLength(left.length));
      }

      expect(sent.toSorted()).toEqual(going.map(({ text }) => text.trim()).toSorted());
      expect(waitingWords().toSorted()).toEqual(left.map(({ text }) => text).toSorted());
      vi.restoreAllMocks();
    }),
    { numRuns: 25, interruptAfterTimeLimit: 45_000, markInterruptAsFailure: true },
  );
  await board.resize(PHONE);
}, 60_000);

it("gives a chat's new agent an empty box and only the words he types there", async () => {
  const client = getHostRuntimeStore().getClient(BOARD_HOST);
  if (!client) throw new Error("The host is not online");
  const sent: string[][] = [];
  vi.spyOn(client, "sendAgentMessage").mockImplementation(async (agent, text) => {
    sent.push([agent, text]);
    return {};
  });
  await userEvent.type(await replyBox("one"), "old words");

  showChats(CHATS.map((chat) => (chat.id === "one" ? { ...chat, agent: "new-agent" } : chat)));

  await find("board-left-reply-one");
  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe(""));
  for (const typed of [" ", "n"]) {
    await userEvent.type(await replyBox("one"), typed);
    await userEvent.clear(await replyBox("one"));
    expect(waitingWords()).toEqual(["old words"]);
  }
  await userEvent.type(await replyBox("one"), "new words");
  (await find("board-send")).click();
  await vi.waitFor(() => expect(waitingWords()).toEqual(["old words"]));

  expect(sent).toEqual([["new-agent", "new words"]]);
  expect(query("board-left-reply-one")?.textContent).toContain("old words");
});

/** The host's agents of chat "one" now; `before` are the live ones it had earlier. */
const showOneWith = (agent: string, before: readonly string[] = []) =>
  showChats(
    CHATS.map((chat) =>
      chat.id === "one"
        ? Object.assign({}, chat, {
            agent,
            before: before.map((id) => ({ id, archived: false, from: "list" as const })),
          })
        : chat,
    ),
  );

it("keeps the words he left for each agent of a chat he cleared twice", async () => {
  const sent = watchMessages(() => Promise.resolve({}));
  await userEvent.type(await replyBox("one"), "first");
  showOneWith("second-agent");
  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe(""));
  await userEvent.type(await replyBox("one"), "second");
  showOneWith("third-agent");
  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe(""));
  await userEvent.type(await replyBox("one"), "third");

  (await find("board-send")).click();

  await vi.waitFor(() => expect(waitingWords().toSorted()).toEqual(["first", "second"]));
  expect(sent).toEqual(["third"]);
  const cards = document.querySelectorAll("[data-testid='board-left-reply-one']");
  expect([...cards].map((card) => /first|second/.exec(card.textContent)?.[0]).toSorted()).toEqual([
    "first",
    "second",
  ]);
});

it.each(["new words", ""])(
  "keeps the old agent's words when he typed to the new one before they were read: %j",
  async (kept) => {
    await userEvent.type(await replyBox("one"), "old words");
    const disk = await vi.waitFor(async () => {
      const saved = await AsyncStorage.getItem("control-board-replies");
      expect(saved).toContain("old words");
      return saved ?? "";
    });
    // The app starts again, and the read of its disk comes back late.
    clearBoard();
    showOneWith("new-agent");
    setReplying(`${BOARD_HOST}:one`, true);
    setBoardView({ kind: "ready", filter: "all" });
    await userEvent.type(await replyBox("one"), "new words");
    if (!kept) await userEvent.clear(await replyBox("one"));
    await AsyncStorage.setItem("control-board-replies", disk);

    await useBoardReplies.persist.rehydrate();

    expect((await find("board-left-reply-one")).textContent).toContain("old words");
    expect((await replyBox("one")).value).toBe(kept);
    expect(waitingWords().toSorted()).toEqual(["old words", kept].filter(Boolean).toSorted());
  },
);

/** The line of the review that holds these words. */
const reviewLine = (words: string) =>
  vi.waitFor(() => {
    const lines = document.querySelectorAll("[data-testid='board-review-reply-one']");
    const line = [...lines].find(({ textContent }) => textContent.includes(words));
    if (!line) throw new Error(`No ${words} in the review`);
    return line;
  });

const inside = <Part extends HTMLElement>(part: Element, testId: string) =>
  vi.waitFor(() => {
    const found = part.querySelector<Part>(`[data-testid='${testId}']`);
    if (!found) throw new Error(`No ${testId}`);
    return found;
  });

/** Where the agent he wrote to is by the time he presses Change. */
const CHANGED = {
  "beside a new agent": () => showOneWith("new-agent", [agentOf("one")]),
  "in a chat that works again": () => showChats([{ ...CHATS[1]!, id: "one", state: "working" }]),
};

it.each(Object.keys(CHANGED) as (keyof typeof CHANGED)[])(
  "Change opens the words and the chat of the agent he wrote to: %s",
  async (place) => {
    const client = getHostRuntimeStore().getClient(BOARD_HOST);
    if (!client) throw new Error("The host is not online");
    const sent: string[][] = [];
    vi.spyOn(client, "sendAgentMessage").mockImplementation(async (agent, text) => {
      if (sent.push([agent, text]) === 1) throw new Error("The host is gone");
      return {};
    });
    await userEvent.type(await replyBox("one"), "old words");
    CHANGED[place]();

    (await find("board-send-review")).click();
    (await inside(await reviewLine("old words"), "board-review-reply-one-change")).click();

    const row = await find("board-changed-reply-one");
    const box = await inside<HTMLTextAreaElement>(row, "board-ready-reply-text-one");
    expect(box.value).toBe("old words");
    await userEvent.clear(box);
    await userEvent.type(box, "better words");
    expect(waitingWords()).toEqual(["better words"]);
    (await find("board-send")).click();
    await inside(row, "board-not-sent-one");
    (await find("board-send")).click();
    await vi.waitFor(() => expect(waitingWords()).toEqual([]));
    expect(sent).toEqual([
      [agentOf("one"), "better words"],
      [agentOf("one"), "better words"],
    ]);

    (await inside(row, "board-changed-reply-open-one")).click();
    expect(useBoardPlace.getState().chatShown).toMatchObject({
      key: `${BOARD_HOST}:one`,
      agentId: agentOf("one"),
    });
  },
);

it("shows both replies of a chat in the review, and Change opens each one's own box", async () => {
  await userEvent.type(await replyBox("one"), "old words");
  showOneWith("new-agent", [agentOf("one")]);
  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe(""));
  await userEvent.type(await replyBox("one"), "new words");
  setReplying(`${BOARD_HOST}:one`, false);

  (await find("board-send-review")).click();
  (await inside(await reviewLine("old words"), "board-review-reply-one-change")).click();
  const row = await find("board-changed-reply-one");
  const old = await inside<HTMLTextAreaElement>(row, "board-ready-reply-text-one");
  expect(old.value).toBe("old words");
  expect(document.querySelectorAll("[data-testid='board-ready-reply-text-one']")).toHaveLength(1);

  (await find("board-send-review")).click();
  (await inside(await reviewLine("new words"), "board-review-reply-one-change")).click();
  await vi.waitFor(async () => expect((await replyBox("one")).value).toBe("new words"));
  expect(query("board-changed-reply-one")).toBeNull();
});

it("says why a reply stays behind, and copies all its words", async () => {
  const words = `  ${"every word ".repeat(60)}end\n`;
  leaveReply("one", words);
  showChats([]);
  const card = await find("board-left-reply-one");
  expect(card.textContent).toContain(i18n.t("board.replyChatArchived"));
  await Clipboard.setStringAsync("");

  const copy = await find("board-left-reply-one-copy");
  copy.click();

  await vi.waitFor(() => expect(copy.textContent).toBe(i18n.t("questions.copiedAnswers")));
  expect(await Clipboard.getStringAsync()).toBe(words);
});

it("drops the reply to an archived chat when he takes it out, and counts it again when the chat is back", async () => {
  leaveReply("one", "ok");
  leaveReply("two", "go");
  showChats([]);
  (await find("board-left-reply-two-take-out")).click();
  await vi.waitFor(() => expect(query("board-left-reply-two")).toBeNull());
  expect(waitingWords()).toEqual(["ok"]);

  showChats(CHATS);

  await vi.waitFor(() => expect(query("board-left-reply-one")).toBeNull());
  expect((await find("board-send-review")).textContent).toContain("1 answer");
});

it("keeps a reply in SEND while its host has no session yet", async () => {
  saveBoardReply({
    serverId: "other-host",
    workspaceId: "one",
    agentId: agentOf("one"),
    projectName: null,
    title: "one",
    text: "ok",
  });

  await vi.waitFor(async () =>
    expect((await find("board-send-review")).textContent).toContain("1 answer"),
  );
  expect(query("board-left-reply-one")).toBeNull();
});

it("keeps a reply in SEND while the host's lists of chats and agents are not here", async () => {
  leaveReply("one", "ok");
  showChats([]);
  await find("board-left-reply-one");

  useSessionStore.getState().setHasHydratedWorkspaces(BOARD_HOST, false);
  useSessionStore.getState().setHasHydratedAgents(BOARD_HOST, false);

  await vi.waitFor(() => expect(query("board-left-reply-one")).toBeNull());
  expect((await find("board-send-review")).textContent).toContain("1 answer");
  useSessionStore.getState().setHasHydratedWorkspaces(BOARD_HOST, true);
});
