import { describe, expect, it } from "vitest";
import { CHAT_MENU_GROUPS, layoutChatMenu, type ChatMenuItemId } from "./layout";

const ALL_ITEMS = new Set<ChatMenuItemId>(CHAT_MENU_GROUPS.flatMap((group) => group.items));

describe("layoutChatMenu", () => {
  it("draws This chat then Workspace in the owner's order", () => {
    expect(layoutChatMenu(ALL_ITEMS)).toEqual([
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
    ]);
  });

  it("keeps the order of the rows a surface offers, whatever order it lists them in", () => {
    const offered = new Set<ChatMenuItemId>(["showSetup", "archive", "copyPath", "renameChat"]);
    expect(layoutChatMenu(offered)).toEqual([
      { id: "chat", items: ["renameChat", "archive"] },
      { id: "workspace", items: ["copyPath", "showSetup"] },
    ]);
  });

  it("drops a group with no rows, so no empty header is drawn", () => {
    expect(layoutChatMenu(new Set<ChatMenuItemId>(["copyPath", "archivedAgents"]))).toEqual([
      { id: "workspace", items: ["copyPath", "archivedAgents"] },
    ]);
    expect(layoutChatMenu(new Set())).toEqual([]);
  });
});
