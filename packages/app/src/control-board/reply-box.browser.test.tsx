import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import {
  BOARD_HOST,
  clearBoard,
  mountBoard,
  showChats,
  type MountedBoard,
  type TestChat,
} from "./board-testing";
import { setBoardView } from "./place-store";
import { setReplying, useBoardReplies } from "./reply-store";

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
