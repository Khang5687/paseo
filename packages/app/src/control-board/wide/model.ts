import type { TFunction } from "i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { permissionRequestTitle } from "@/agent-stream/permission-title";
import { commandName } from "@/needs-you/command-steps";
import type { AnswerFor, NeedsYouChat } from "@/needs-you/model";
import { isQuestionAnswered } from "@/questions/answer-message";
import type { PendingPermission } from "@/types/shared";
import {
  isChatFullyAnswered,
  listBoardQuestions,
  type BoardQuestion,
  type WorkingChat,
} from "../model";
import type { ReadyChat } from "../ready";
import type { StreetPersonState, StreetShop } from "../scene/street-model";
import type { BoardTodo } from "../todos";

// What the wide board lists and what its answer box holds (docs/control-board.md, "The wide
// board"). Views over the board's own lists, so the lamps, the rows and the street agree.

/** The three lamps over the list; the one picked says what the list shows. */
export type WideTab = "need" | "finished" | "working";

interface ChatPlace {
  serverId: string;
  workspaceId: string;
}

export function chatKeyOf({ serverId, workspaceId }: ChatPlace): string {
  return `${serverId}:${workspaceId}`;
}

/** The waiting chats he is not done with: an answered chat only waits for SEND. */
export function countNeedYou(chats: readonly NeedsYouChat[], answerFor: AnswerFor): number {
  return chats.filter((chat) => !isChatFullyAnswered(chat, answerFor)).length;
}

/** A chat that waits on nothing, with something it asked him to do himself. */
export interface TodoChat extends ChatPlace {
  key: string;
  agentId: string;
  projectName: string | null;
  title: string;
  todos: BoardTodo[];
}

/**
 * The to-dos of chats that are not in the waiting list, one row per chat: those listed lately, and
 * the chats that have only old ones.
 */
export function listTodoChats(
  todos: readonly BoardTodo[],
  waiting: readonly NeedsYouChat[],
): { current: TodoChat[]; old: TodoChat[] } {
  const waits = new Set(waiting.map((chat) => chat.key));
  const byKey = new Map<string, TodoChat>();
  for (const todo of todos) {
    const { serverId, workspaceId, agentId, projectName, title } = todo.row;
    const key = chatKeyOf(todo.row);
    if (waits.has(key)) continue;
    const chat = byKey.get(key);
    if (chat) chat.todos.push(todo);
    else byKey.set(key, { key, serverId, workspaceId, agentId, projectName, title, todos: [todo] });
  }
  const chats = [...byKey.values()];
  const isOld = (chat: TodoChat) => chat.todos.every((todo) => todo.row.todo.old);
  return { current: chats.filter((chat) => !isOld(chat)), old: chats.filter(isOld) };
}

/** One thing of a chat the answer box can show. */
export type WideAsk =
  | { kind: "permission"; key: string; open: true; permission: PendingPermission }
  | { kind: "question"; key: string; open: boolean; entry: BoardQuestion }
  /** `open`: the chat waits on its command. A to-do without one, or an old one, never holds him up. */
  | { kind: "todo"; key: string; open: boolean; todo: BoardTodo };

/** Everything the chat asks, in the order he takes it. */
export function listChatAsks(input: {
  chatKey: string;
  /** Null when the chat waits on nothing. */
  waiting: NeedsYouChat | null;
  todos: readonly BoardTodo[];
  answerFor: AnswerFor;
}): WideAsk[] {
  const { chatKey, waiting, todos, answerFor } = input;
  const asks: WideAsk[] = [];
  for (const permission of waiting?.permissions ?? []) {
    asks.push({ kind: "permission", key: permission.key, open: true, permission });
  }
  for (const entry of waiting ? listBoardQuestions(waiting) : []) {
    const answer = answerFor(waiting?.serverId ?? "", entry.agentId, entry.question);
    asks.push({ kind: "question", key: entry.key, open: !isQuestionAnswered(answer), entry });
  }
  const own = todos.filter((todo) => chatKeyOf(todo.row) === chatKey);
  for (const todo of own) {
    const waitsOnRun = waiting !== null && todo.steps.some((step) => step.current);
    const open = waitsOnRun && !todo.row.todo.old;
    asks.push({ kind: "todo", key: todo.row.key, open, todo });
  }
  // `buildBoardTodos` puts old ones last already; the ones the chat waits on come first.
  return [
    ...asks.filter((ask) => ask.kind !== "todo"),
    ...asks.filter((ask) => ask.kind === "todo" && ask.open),
    ...asks.filter((ask) => ask.kind === "todo" && !ask.open),
  ];
}

/**
 * What the answer box shows: the ask he picked, else the first one open, else the answers he gave.
 * Null when the chat waits on no card: the box is its composer.
 */
export function pickAsk(
  asks: readonly WideAsk[],
  picked: string | null,
): WideAsk | "answers" | null {
  const chosen = asks.find((ask) => ask.key === picked) ?? asks.find((ask) => ask.open);
  if (chosen) return chosen;
  return asks.some((ask) => ask.kind === "question") ? "answers" : null;
}

/** Where he goes once `key` has its answer: the next open ask after it, round to the first. */
export function nextAskKey(asks: readonly WideAsk[], key: string): string | null {
  const at = asks.findIndex((ask) => ask.key === key);
  const after = [...asks.slice(at + 1), ...asks.slice(0, Math.max(0, at))];
  return after.find((ask) => ask.open)?.key ?? null;
}

export interface RowLine {
  text: string;
  tone: "ask" | "done" | "failed" | "working" | "todo";
}

/** The commands a waiting chat waits on, as steps of one job. */
function describeCommands(chat: NeedsYouChat, todos: readonly BoardTodo[], t: TFunction): string {
  const steps = todos
    .filter((todo) => chatKeyOf(todo.row) === chat.key && !todo.row.todo.old)
    .flatMap((todo) => todo.steps);
  const at = steps.findIndex((step) => step.current);
  if (at < 0) return (chat.waitingCommandNames ?? chat.waitingCommands).join(", ");
  const what = commandName(steps[at].command);
  return steps.length > 1
    ? t("board.wide.runStep", { step: at + 1, total: steps.length, what })
    : t("board.wide.runOne", { what });
}

/** What a waiting chat wants, in the one line its row has. */
export function describeWaiting(
  chat: NeedsYouChat,
  input: {
    answerFor: AnswerFor;
    todos: readonly BoardTodo[];
    /** The last SEND did not reach it. */
    notSent: boolean;
    t: TFunction;
  },
): RowLine {
  const { answerFor, todos, notSent, t } = input;
  if (notSent) return { text: t("board.notSent"), tone: "failed" };
  const permission = chat.permissions[0];
  if (permission) {
    const what = permissionRequestTitle(permission.request);
    return {
      text: what ? t("board.wide.asksTo", { what }) : t("board.permissionShort"),
      tone: "ask",
    };
  }
  const questions = listBoardQuestions(chat);
  const open = questions.filter(
    ({ agentId, question }) => !isQuestionAnswered(answerFor(chat.serverId, agentId, question)),
  );
  if (open.length === 0 && chat.waitingCommands.length > 0) {
    return { text: describeCommands(chat, todos, t), tone: "ask" };
  }
  if (questions.length === 0) return { text: t("board.inReply"), tone: "ask" };
  if (open.length === 0) return { text: t("board.wide.answered"), tone: "done" };
  if (open.length < questions.length) {
    const done = questions.length - open.length;
    return { text: t("board.wide.someAnswered", { done, total: questions.length }), tone: "ask" };
  }
  const title = stripMarkdownToText(questions[0].question.title);
  if (questions.length === 1)
    return { text: title || t("board.questions", { count: 1 }), tone: "ask" };
  const count = t("board.questions", { count: questions.length });
  return { text: title ? `${count}: ${title}` : count, tone: "ask" };
}

const TAP_ORDER: readonly StreetPersonState[] = ["ask", "fail", "done", "work"];

/** The chat a tap on a shop opens: the one there that waits first. Null at a shut shop. */
export function shopChatKey(
  shop: Pick<StreetShop, "people">,
  /** The board's lists, each in its own order. */
  lists: Record<StreetPersonState, readonly { key: string }[]>,
): string | null {
  const there = new Set(shop.people.map((person) => person.id));
  for (const state of TAP_ORDER) {
    const chat = lists[state].find(({ key }) => there.has(key));
    if (chat) return chat.key;
  }
  return null;
}

/** The list a chat is in now. */
export function tabOfChat(
  key: string,
  lists: {
    waiting: readonly NeedsYouChat[];
    ready: readonly ReadyChat[];
    working: readonly WorkingChat[];
  },
): WideTab {
  const has = (list: readonly { key: string }[]) => list.some((chat) => chat.key === key);
  if (has(lists.waiting)) return "need";
  if (has(lists.ready)) return "finished";
  return has(lists.working) ? "working" : "need";
}
