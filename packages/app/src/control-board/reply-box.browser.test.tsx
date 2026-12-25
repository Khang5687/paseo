import { array, assert as assertProperty, asyncProperty, constantFrom, record } from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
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
import { setBoardView } from "./place-store";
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
    key: `${BOARD_HOST}:${id}`,
    serverId: BOARD_HOST,
    workspaceId: id,
    agentId: agentOf(id),
    projectName: null,
    title: id,
    text,
  });

const PHONE = { width: 390, height: 844 };
const KEPT = array(
  record({
    text: constantFrom("ok", "Đổi màu nhé 🙂", "one\ntwo", "long ".repeat(200)),
    chat: constantFrom("here", "archiving", "archived"),
  }),
  { minLength: 1, maxLength: 4 },
);

it("rule: SEND takes every reply but the ones whose chat is archived, and those stay on the board", async () => {
  const screens = constantFrom(PHONE, { width: 844, height: 390 }, { width: 1180, height: 820 });
  await assertProperty(
    asyncProperty(screens, KEPT, async (screen, kept) => {
      clearBoard();
      const sent = watchMessages(() => Promise.resolve({}));
      const replies = kept.map((reply, index) => ({ ...reply, id: `chat-${index}` }));
      const left = replies.filter(({ chat }) => chat !== "here");
      const going = replies.filter(({ chat }) => chat === "here");
      showChats([
        { id: "asks", title: "Asks", state: "waiting", questions: [{}] },
        ...replies
          .filter(({ chat }) => chat !== "archived")
          .map(
            ({ id, chat }): TestChat => ({
              id,
              title: id,
              state: "ready",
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
          expect(query(`board-left-reply-${id}`) !== null).toBe(chat !== "here");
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

it("keeps a reply in SEND while the host's list of chats is not here", async () => {
  leaveReply("one", "ok");
  showChats([]);
  await find("board-left-reply-one");

  useSessionStore.getState().setHasHydratedWorkspaces(BOARD_HOST, false);

  await vi.waitFor(() => expect(query("board-left-reply-one")).toBeNull());
  expect((await find("board-send-review")).textContent).toContain("1 answer");
  useSessionStore.getState().setHasHydratedWorkspaces(BOARD_HOST, true);
});
