import { beforeEach, describe, expect, test } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { NeedsYouChat } from "@/needs-you/model";
import {
  BOARD_CHAT_LAYOUT,
  clampChatShare,
  pickAskingAgent,
  resolveBoardRound,
  settleQuestionSheet,
  sheetBarClearance,
  typingScrollTop,
  type BoardChatTarget,
} from "./chat-side";
import {
  closeBoardChat,
  focusBoardChat,
  followBoardChat,
  openFocusedChat,
  openListedChat,
  releaseBoardChat,
  setBoardView,
  useBoardPlace,
} from "./place-store";

const QUESTION: AgentOpenQuestion = {
  id: "Q1",
  label: "Q1",
  title: "Which one?",
  body: "",
  pick: "A",
  askedAt: "2026-01-01",
};

function chat(workspaceId: string, askingAgents: string[] = [`${workspaceId}-main`]): NeedsYouChat {
  return {
    key: `omen:${workspaceId}`,
    serverId: "omen",
    workspaceId,
    projectId: "repo",
    projectName: "Repo",
    title: `Chat ${workspaceId}`,
    waitingSince: 1,
    questionGroups: askingAgents.map((agentId) => ({ agentId, questions: [QUESTION] })),
    permissions: [],
    waitingCommands: [],
  };
}

function targetOf(entry: NeedsYouChat): BoardChatTarget {
  const { key, serverId, workspaceId, projectId, projectName, title } = entry;
  const agentId = `${workspaceId}-main`;
  return { key, serverId, workspaceId, agentId, projectId, projectName, title };
}

const alpha = chat("alpha");
const beta = chat("beta");
const gamma = chat("gamma");
const chats = [alpha, beta, gamma];

/** The board as the screen resolves it from the place store. */
function round(waiting: readonly NeedsYouChat[]) {
  const { focusKey, chatOpen: open, chatShown: shown } = useBoardPlace.getState();
  return resolveBoardRound({ chats: waiting, focusKey, open, shown, targetOf });
}

beforeEach(() => useBoardPlace.setState(useBoardPlace.getInitialState(), true));

describe("the two sides of a round", () => {
  test("closed: the question alone, on the oldest chat", () => {
    expect(round(chats)).toMatchObject({ queue: { focus: alpha }, side: null, held: false });
  });

  test("Next chat takes both sides along and the chat stays open", () => {
    openFocusedChat(targetOf(alpha));
    focusBoardChat(beta.key);
    expect(round(chats)).toMatchObject({
      queue: { focus: beta, nextUp: [alpha, gamma] },
      side: { key: beta.key },
      held: false,
    });
  });

  test("a chat that arrives earlier in the list never takes the open chat's place", () => {
    openFocusedChat(targetOf(beta));
    expect(round([chat("older"), ...chats]).side?.key).toBe(beta.key);
  });

  test("a chat answered in its own composer stays, with no question beside it", () => {
    openFocusedChat(targetOf(alpha));
    expect(round([beta, gamma])).toMatchObject({
      queue: { focus: null, nextUp: [beta, gamma] },
      side: { key: alpha.key },
      held: true,
    });
  });

  test("the open chat gets its question back when it asks again", () => {
    openListedChat(targetOf(beta));
    expect(round([alpha]).held).toBe(true);
    expect(round([alpha, beta])).toMatchObject({ queue: { focus: beta }, held: false });
  });

  test("a SEND that answered the open chat moves both sides to the oldest chat left", () => {
    openFocusedChat(targetOf(beta));
    releaseBoardChat();
    expect(round([alpha, gamma])).toMatchObject({
      queue: { focus: alpha },
      side: { key: alpha.key },
      held: false,
    });
  });

  test("open with nothing waiting shows no chat, and the next chat that waits opens beside", () => {
    openFocusedChat(targetOf(alpha));
    releaseBoardChat();
    expect(round([])).toMatchObject({ queue: { focus: null }, side: null });
    expect(round([gamma]).side?.key).toBe(gamma.key);
  });
});

describe("Close goes back to where the chat was opened", () => {
  test("from the round: the same chat's question", () => {
    openFocusedChat(targetOf(beta));
    closeBoardChat();
    expect(useBoardPlace.getState().view).toEqual({ kind: "round" });
    expect(round(chats)).toMatchObject({ queue: { focus: beta }, side: null });
  });

  test("from READY: the list, and the pick in the round is untouched", () => {
    focusBoardChat(gamma.key);
    setBoardView({ kind: "ready", filter: "failed" });
    openListedChat({ ...targetOf(alpha), key: "omen:done", workspaceId: "done" });
    expect(round(chats)).toMatchObject({ side: { workspaceId: "done" }, held: true });
    closeBoardChat();
    expect(useBoardPlace.getState().view).toEqual({ kind: "ready", filter: "failed" });
    expect(round(chats).queue.focus).toBe(gamma);
  });

  test("after moving on from a READY chat: the round, on the chat he moved to", () => {
    setBoardView({ kind: "ready", filter: "all" });
    openListedChat({ ...targetOf(alpha), key: "omen:done", workspaceId: "done" });
    focusBoardChat(beta.key);
    followBoardChat(targetOf(beta));
    closeBoardChat();
    expect(useBoardPlace.getState().view).toEqual({ kind: "round" });
    expect(round(chats).queue.focus).toBe(beta);
  });
});

describe("the agent shown for a waiting chat", () => {
  test("the chat's own agent when it asks, whoever else does", () => {
    expect(pickAskingAgent(chat("alpha", ["helper", "root"]), "root")).toBe("root");
  });

  test("the subagent that asks when the chat's own agent does not", () => {
    expect(pickAskingAgent(chat("alpha", ["helper"]), "root")).toBe("helper");
  });

  test("the chat's own agent when it asks in its reply, with no card", () => {
    expect(pickAskingAgent(chat("alpha", []), "root")).toBe("root");
    expect(pickAskingAgent(chat("alpha", []), null)).toBeNull();
  });
});

describe("the room the keyboard leaves", () => {
  test("the phone's bar of keys counts without the safe area, and never below zero", () => {
    expect(sheetBarClearance(100, 24)).toBe(76);
    expect(sheetBarClearance(0, 24)).toBe(0);
  });

  test("a card that fits shows from its top", () => {
    const top = typingScrollTop({ cardTop: 200, boxBottom: 440, viewHeight: 300 });
    expect(top).toBeLessThanOrEqual(200);
    expect(top + 300).toBeGreaterThan(440);
  });

  test("a card too tall keeps the whole answer box, down to its bottom edge", () => {
    const top = typingScrollTop({ cardTop: 200, boxBottom: 700, viewHeight: 220 });
    expect(top).toBeGreaterThan(200);
    expect(top + 220).toBeGreaterThan(700);
    expect(top + 220).toBeLessThan(720);
  });

  test("the first card never scrolls over the top", () => {
    expect(typingScrollTop({ cardTop: 0, boxBottom: 200, viewHeight: 400 })).toBe(0);
  });
});

describe("sizes", () => {
  test("a dragged split leaves both halves usable", () => {
    expect(clampChatShare(0.02)).toBe(BOARD_CHAT_LAYOUT.tallMinShare);
    expect(clampChatShare(0.99)).toBe(1 - BOARD_CHAT_LAYOUT.tallMinShare);
    expect(clampChatShare(0.5)).toBe(0.5);
    expect(clampChatShare(Number.NaN)).toBe(BOARD_CHAT_LAYOUT.tallChatShare);
  });

  test("the phone's question settles where the flick goes, else at the nearer end", () => {
    const sheet = { barHeight: 70, fullHeight: 700 };
    expect(settleQuestionSheet({ ...sheet, height: 120, velocityY: -900 })).toBe(true);
    expect(settleQuestionSheet({ ...sheet, height: 650, velocityY: 900 })).toBe(false);
    expect(settleQuestionSheet({ ...sheet, height: 500, velocityY: 40 })).toBe(true);
    expect(settleQuestionSheet({ ...sheet, height: 200, velocityY: -40 })).toBe(false);
  });
});
