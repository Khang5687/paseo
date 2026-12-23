import { solveShellLayout } from "@/shell-layout/solver";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { parseHostWorkspaceRouteFromPathname } from "@/utils/host-routes";
import type { NeedsYouChat, OwnerTodoRow } from "../model";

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
 * The to-dos that make the listed chats wait, and every other chat's old ones that name a command.
 * Plain to-dos stay on the Needs you page.
 */
export function listWaitingTodos(
  todos: readonly OwnerTodoRow[],
  chats: readonly NeedsYouChat[],
  openChatKey: string | null,
): OwnerTodoRow[] {
  const waiting = new Set(
    chats.filter((chat) => chat.waitingCommands.length > 0).map((chat) => chat.key),
  );
  return todos.filter((row) => {
    if (!row.todo.commands?.length) return false;
    const chatKey = `${row.serverId}:${row.workspaceId}`;
    return row.todo.old ? chatKey !== openChatKey : waiting.has(chatKey);
  });
}
