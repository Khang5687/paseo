import { waitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import { listWorkingChats, type WorkingChat } from "@/control-board/model";
import { solveShellLayout } from "@/shell-layout/solver";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { parseHostWorkspaceRouteFromPathname } from "@/utils/host-routes";
import type { NeedsYouChat, NeedsYouSessionInput, OwnerTodoRow } from "../model";

export const WATCH_COLUMN_WIDTH = 420;
/** Narrower windows have no empty band beside the chat to put the column in. */
export const WATCH_COLUMN_MIN_WINDOW_WIDTH = 1700;
/** What the chat keeps once the sidebar, the Explorer and the column have taken their widths. */
export const WATCH_COLUMN_MIN_CHAT_WIDTH = 640;

/** The column sits beside a chat, or a chat being started; every other page has its own use. */
export function isWatchColumnRoute(pathname: string): boolean {
  return pathname === "/new" || parseHostWorkspaceRouteFromPathname(pathname) !== null;
}

/**
 * The window that is left for the shell once the Watch column has taken its width, or null when
 * the column has no room. The shell solves inside the narrower window, so header, tab rail and
 * Explorer widths come out right without the solver knowing the column.
 */
export function resolveViewportBesideWatchColumn(
  viewport: ViewportSnapshot,
  intent: ShellIntent,
): ViewportSnapshot | null {
  if (viewport.width < WATCH_COLUMN_MIN_WINDOW_WIDTH) return null;
  if (!intent.chromeEnabled || intent.focusMode) return null;
  const beside = { ...viewport, width: viewport.width - WATCH_COLUMN_WIDTH };
  const chatWidth = solveShellLayout(beside, intent).center.width;
  return chatWidth >= WATCH_COLUMN_MIN_CHAT_WIDTH ? beside : null;
}

/** The chat being read is one line, not a second copy of the questions already in view. */
export function splitOpenChat(
  chats: readonly NeedsYouChat[],
  openChatKey: string | null,
): { openChat: NeedsYouChat | null; others: NeedsYouChat[] } {
  return {
    openChat: chats.find((chat) => chat.key === openChatKey) ?? null,
    others: chats.filter((chat) => chat.key !== openChatKey),
  };
}

/**
 * Every chat at work, longest turn first. A workspace's own status time follows the chat's last
 * activity, so it always reads "now" and changes with every streamed step; the turn's start does
 * neither. Null when no turn is open, as when only a subagent works.
 */
export function listChatsAtWork(
  sessions: Readonly<Record<string, NeedsYouSessionInput>>,
): WorkingChat[] {
  const startOf = ({ serverId, workspaceId }: WorkingChat): number | null => {
    const session = sessions[serverId];
    let earliest: number | null = null;
    for (const agentId of session?.threadAgents.get(workspaceId)?.agentIds ?? []) {
      const turn = session?.agents.get(agentId)?.turn;
      if (turn?.phase !== "open" || !turn.startedAt) continue;
      const startedAt = turn.startedAt.getTime();
      if (earliest === null || startedAt < earliest) earliest = startedAt;
    }
    return earliest;
  };
  const chats = listWorkingChats(sessions);
  for (const chat of chats) chat.runningSince = startOf(chat);
  return chats.sort(
    (a, b) =>
      (a.runningSince ?? Number.MAX_SAFE_INTEGER) - (b.runningSince ?? Number.MAX_SAFE_INTEGER) ||
      a.key.localeCompare(b.key),
  );
}

/** The to-dos that make the listed chats wait. Plain to-dos stay on the Needs you page. */
export function listWaitingTodos(
  todos: readonly OwnerTodoRow[],
  chats: readonly NeedsYouChat[],
): OwnerTodoRow[] {
  const waiting = new Set(
    chats.filter((chat) => chat.waitingCommands.length > 0).map((chat) => chat.key),
  );
  return todos.filter(
    (row) =>
      waiting.has(`${row.serverId}:${row.workspaceId}`) &&
      waitingCommandTodos([row.todo]).length > 0,
  );
}
