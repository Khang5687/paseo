import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import type {
  AgentOpenQuestion,
  AgentOwnerTodo,
  AgentQuestionAnswer,
} from "@getpaseo/protocol/messages";
import { questionKey, type AnswerFor, type NeedsYouChat } from "@/needs-you/model";
import type { PendingPermission } from "@/types/shared";
import type { StreetPerson } from "../scene/street-model";
import { buildBoardTodos } from "../todos";
import {
  countNeedYou,
  describeWaiting,
  listChatAsks,
  listTodoChats,
  nextAskKey,
  pickAsk,
  shopChatKey,
} from "./model";

function question(id: string): AgentOpenQuestion {
  return { id, label: id, title: `Title ${id}`, body: "", pick: "yes", askedAt: "2026-01-01" };
}

function chat(id: string, input: Partial<NeedsYouChat> = {}): NeedsYouChat {
  return {
    key: `host:${id}`,
    serverId: "host",
    workspaceId: id,
    projectId: null,
    projectName: null,
    title: `Chat ${id}`,
    waitingSince: null,
    questionGroups: [],
    permissions: [],
    waitingCommands: [],
    ...input,
  };
}

function asking(id: string, ...questions: string[]): NeedsYouChat {
  return chat(id, {
    questionGroups: [{ agentId: "agent", questions: questions.map(question) }],
  } as Partial<NeedsYouChat>);
}

function todos(...rows: { chat: string; todo: Partial<AgentOwnerTodo> & { id: string } }[]) {
  return buildBoardTodos(
    rows.map(({ chat: workspaceId, todo }) => ({
      key: `host:agent:${todo.id}`,
      serverId: "host",
      workspaceId,
      agentId: "agent",
      projectName: null,
      title: `Chat ${workspaceId}`,
      cwd: "/repo",
      todo: { text: `Do ${todo.id}`, listedAt: "2026-01-01T00:00:00.000Z", ...todo },
    })),
    () => true,
  );
}

function command(label: string) {
  return { label, code: `echo ${label}`, info: "bash" };
}

/** Answers by question id. */
function answers(...ids: string[]): AnswerFor {
  const answer = { pick: true, text: "", files: [] } as unknown as AgentQuestionAnswer;
  return (_serverId, _agentId, { id }) => (ids.includes(id) ? answer : undefined);
}

const key = (id: string) => questionKey("host", "agent", id);
const words = ((name: string, values: object = {}) =>
  `${name} ${JSON.stringify(values)}`) as unknown as TFunction;

describe("the answer box", () => {
  const waiting = asking("a", "Q1", "Q2", "Q3");
  const list = (answerFor: AnswerFor) =>
    listChatAsks({ chatKey: waiting.key, waiting, todos: [], answerFor });

  test("starts on the first open question and stays on the one he picked", () => {
    const asks = list(answers("Q1"));
    expect(pickAsk(asks, null)).toMatchObject({ key: key("Q2") });
    expect(pickAsk(asks, key("Q1"))).toMatchObject({ key: key("Q1") });
  });

  test("goes to the next open question after the one answered, round to the first", () => {
    expect(nextAskKey(list(answers()), key("Q2"))).toBe(key("Q3"));
    expect(nextAskKey(list(answers()), key("Q3"))).toBe(key("Q1"));
    expect(nextAskKey(list(answers("Q1", "Q2")), key("Q3"))).toBeNull();
  });

  test("shows his answers once every question has one, and the composer with no card at all", () => {
    expect(pickAsk(list(answers("Q1", "Q2", "Q3")), null)).toBe("answers");
    const prose = listChatAsks({
      chatKey: "host:p",
      waiting: chat("p"),
      todos: [],
      answerFor: answers(),
    });
    expect(pickAsk(prose, null)).toBeNull();
  });

  test("puts a permission first, then questions, then the command the chat waits on", () => {
    const mixed = chat("m", {
      ...asking("m", "Q1"),
      permissions: [{ key: "permission" } as PendingPermission],
      waitingCommands: ["C1"],
    });
    const asks = listChatAsks({
      chatKey: mixed.key,
      waiting: mixed,
      todos: todos(
        { chat: "m", todo: { id: "old", old: true, commands: [command("C9")] } },
        { chat: "m", todo: { id: "note" } },
        { chat: "m", todo: { id: "run", commands: [command("C1")] } },
        { chat: "other", todo: { id: "elsewhere" } },
      ),
      answerFor: answers(),
    });
    expect(asks.map((ask) => [ask.key, ask.open])).toEqual([
      ["permission", true],
      [key("Q1"), true],
      ["host:agent:run", true],
      ["host:agent:note", false],
      ["host:agent:old", false],
    ]);
  });
});

describe("the list", () => {
  test("Need you counts only the chats he is not done with", () => {
    expect(countNeedYou([asking("a", "Q1"), asking("b", "Q2"), chat("c")], answers("Q1"))).toBe(2);
  });

  test("a to-do's chat has one row, folded away when all it has is old", () => {
    const { current, old } = listTodoChats(
      todos(
        { chat: "waits", todo: { id: "1" } },
        { chat: "a", todo: { id: "2" } },
        { chat: "a", todo: { id: "3", old: true } },
        { chat: "b", todo: { id: "4", old: true } },
      ),
      [chat("waits")],
    );
    expect(current.map((entry) => [entry.key, entry.todos.length])).toEqual([["host:a", 2]]);
    expect(old.map((entry) => entry.key)).toEqual(["host:b"]);
  });

  test("a row says what is left, that it is done, or that it was not sent", () => {
    const waiting = asking("a", "Q1", "Q2");
    const say = (answerFor: AnswerFor, notSent = false) =>
      describeWaiting(waiting, { answerFor, todos: [], notSent, t: words });
    expect(say(answers()).text).toContain("Title Q1");
    expect(say(answers("Q1"))).toEqual({
      text: 'board.wide.someAnswered {"done":1,"total":2}',
      tone: "ask",
    });
    expect(say(answers("Q1", "Q2")).tone).toBe("done");
    expect(say(answers("Q1", "Q2"), true).tone).toBe("failed");
  });

  test("a chat with commands says which step is next", () => {
    const waiting = chat("a", { waitingCommands: ["C1", "C2"] });
    const list = todos({
      chat: "a",
      todo: {
        id: "run",
        commands: [{ ...command("C1"), ran: true } as never, command("C2")],
      },
    });
    const { text } = describeWaiting(waiting, {
      answerFor: answers(),
      todos: list,
      notSent: false,
      t: words,
    });
    expect(text).toContain("board.wide.runStep");
    expect(text).toContain('"total":2');
  });
});

test("a tap on a shop opens the chat there that waits first, and a shut shop none", () => {
  const people = (...ids: string[]) =>
    ids.map((id): StreetPerson => ({ id, seat: 0, state: "work", manager: false }));
  const lists = {
    ask: [{ key: "x" }, { key: "asks" }],
    fail: [{ key: "failed" }],
    done: [],
    work: [{ key: "works" }],
  };
  expect(shopChatKey({ people: people("works", "asks", "failed") }, lists)).toBe("asks");
  expect(shopChatKey({ people: people("works", "failed") }, lists)).toBe("failed");
  expect(shopChatKey({ people: [] }, lists)).toBeNull();
});
