/**
 * The one chat menu's rows, in order. The sidebar row menu (kebab, right click, long press) and the
 * workspace top bar ⋯ render this one list, so the two cannot drift apart. A row a surface cannot
 * offer is left out; its neighbours keep their order.
 */
export const CHAT_MENU_GROUPS = [
  {
    id: "chat",
    items: [
      "pause",
      "sideTopics",
      "openTask",
      "find",
      "ownMessages",
      "markRead",
      "pin",
      "labels",
      "renameChat",
      "copyAgentId",
      "hideFromAgents",
      "select",
      "archive",
    ],
  },
  {
    id: "workspace",
    items: [
      "copyPath",
      "openInFileManager",
      "copyBranchName",
      "renameWorkspace",
      "importSession",
      "archivedAgents",
      "showSetup",
    ],
  },
] as const;

export type ChatMenuGroupId = (typeof CHAT_MENU_GROUPS)[number]["id"];
export type ChatMenuItemId = (typeof CHAT_MENU_GROUPS)[number]["items"][number];

export interface ChatMenuGroupLayout {
  id: ChatMenuGroupId;
  items: ChatMenuItemId[];
}

/** The groups and rows to draw, given which rows this surface can offer. Empty groups drop out. */
export function layoutChatMenu(offered: ReadonlySet<ChatMenuItemId>): ChatMenuGroupLayout[] {
  const groups: ChatMenuGroupLayout[] = [];
  for (const group of CHAT_MENU_GROUPS) {
    const items = group.items.filter((item) => offered.has(item));
    if (items.length > 0) groups.push({ id: group.id, items });
  }
  return groups;
}
