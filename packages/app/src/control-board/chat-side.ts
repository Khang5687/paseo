import type { NeedsYouChat } from "@/needs-you/model";
import { buildBoardQueue, type BoardQueue } from "./model";

// The chat beside its question (docs/control-board.md, "Chat beside the question"): which chat
// the chat side shows, and every size of the layouts around it.

/** Where the two halves sit and how big they are. Change the layout here and nowhere else. */
export const BOARD_CHAT_LAYOUT = {
  /** Wide: the question's share of the row, on the left; the chat gets the rest. */
  wideQuestionShare: 0.4,
  /** Wide: on a big screen the question stops growing here and the chat takes what is left. */
  wideQuestionMaxWidth: 680,
  /** Tall: the chat's share of the height, on top, until the owner drags the handle. */
  tallChatShare: 0.58,
  /** Tall: the handle never squeezes either half under this share. */
  tallMinShare: 0.25,
  /** Tall: the strip the handle sits in. */
  tallHandleHeight: 24,
  /** Phone: the question bar at the bottom, without the safe area. */
  phoneBarHeight: 68,
  /** Phone: what the pulled-up question leaves of the chat, under the status bar. */
  phoneSheetTopGap: 52,
} as const;

/** A dragged split, kept so that both halves stay usable. */
export function clampChatShare(share: number): number {
  const { tallMinShare, tallChatShare } = BOARD_CHAT_LAYOUT;
  if (!Number.isFinite(share)) return tallChatShare;
  return Math.min(1 - tallMinShare, Math.max(tallMinShare, share));
}

/** Where the phone's question rests once a drag ends: a flick decides, else the nearer end. */
export function settleQuestionSheet(input: {
  height: number;
  barHeight: number;
  fullHeight: number;
  /** Downwards is positive, in points per second. */
  velocityY: number;
}): boolean {
  "worklet";
  if (Math.abs(input.velocityY) > 500) return input.velocityY < 0;
  return input.height > (input.barHeight + input.fullHeight) / 2;
}

/**
 * What the phone's bar of keys under the question leaves for the keyboard to fill before it reaches
 * the question. The bar's height includes the bottom safe area, which the keyboard's own does not.
 */
export function sheetBarClearance(barHeight: number, bottomInset: number): number {
  return Math.max(0, barHeight - bottomInset);
}

/** Around the card typed in, so its border and the box's ring show too. */
const TYPING_GAP = 8;

/**
 * Where the question scrolls to while an answer is typed: its card from the top, or, when that is
 * more than the keyboard leaves, the whole answer box with as much of the card as fits over it.
 */
export function typingScrollTop(input: {
  cardTop: number;
  boxBottom: number;
  viewHeight: number;
}): number {
  const cardFromTop = input.cardTop - TYPING_GAP;
  const boxAtBottom = input.boxBottom + TYPING_GAP - input.viewHeight;
  return Math.max(0, cardFromTop, boxAtBottom);
}

/** The chat on the chat side: enough to show it after it stopped waiting. */
export interface BoardChatTarget {
  /** `serverId:workspaceId`, as on every board row. */
  key: string;
  serverId: string;
  workspaceId: string;
  /** The agent whose conversation shows. */
  agentId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
}

/**
 * The agent to show for a waiting chat: the one that asks, so the chat side holds the words around
 * the question. With several asking, or none (it asks in its reply), the chat's own agent.
 */
export function pickAskingAgent(chat: NeedsYouChat, rootAgentId: string | null): string | null {
  const asking = [
    ...chat.questionGroups.map((group) => group.agentId),
    ...chat.permissions.map((permission) => permission.agentId),
  ];
  if (rootAgentId && asking.includes(rootAgentId)) return rootAgentId;
  return asking[0] ?? rootAgentId;
}

export interface BoardRound {
  /** The question side; no focus while it shows a chat that does not wait. */
  queue: BoardQueue;
  /** The chat side's chat; null while it is closed or nothing waits. */
  side: BoardChatTarget | null;
  /** The chat side shows a chat that does not wait on the owner now. */
  held: boolean;
}

/**
 * The two sides of a round, always the same chat. With the chat open the board stays on the chat
 * shown even when it stops waiting: he may have answered in the chat itself, and the agent's reply
 * is what he wants to read. He leaves it with Next chat, a pick, SEND or Close.
 */
export function resolveBoardRound(input: {
  chats: readonly NeedsYouChat[];
  focusKey: string | null;
  /** The chat side is open. */
  open: boolean;
  /** The chat the side showed last. */
  shown: BoardChatTarget | null;
  targetOf: (chat: NeedsYouChat) => BoardChatTarget | null;
}): BoardRound {
  const { chats, focusKey, open, shown, targetOf } = input;
  if (!open) return { queue: buildBoardQueue(chats, focusKey), side: null, held: false };
  if (shown && !chats.some((chat) => chat.key === shown.key)) {
    return { queue: { focus: null, nextUp: [...chats] }, side: shown, held: true };
  }
  const queue = buildBoardQueue(chats, shown?.key ?? focusKey);
  return { queue, side: queue.focus ? targetOf(queue.focus) : null, held: false };
}

export function sameChatTarget(a: BoardChatTarget | null, b: BoardChatTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.key === b.key &&
    a.agentId === b.agentId &&
    a.projectId === b.projectId &&
    a.projectName === b.projectName &&
    a.title === b.title
  );
}
