import { describe, expect, it } from "vitest";
import type { SplitNode } from "@/stores/workspace-layout-actions";
import type { WorkspaceTab, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { findChatToWriteIn } from "./message-box";

const TARGETS: Record<string, WorkspaceTabTarget> = {
  "chat-1": { kind: "agent", agentId: "1" },
  "chat-2": { kind: "agent", agentId: "2" },
  "chat-3": { kind: "agent", agentId: "3" },
  draft: { kind: "draft", draftId: "draft" },
  files: { kind: "files" },
  terminal: { kind: "terminal", terminalId: "t" },
  browser: { kind: "browser", browserId: "b" },
};

function pane(id: string, tabIds: string[], focusedTabId: string): SplitNode {
  const tabs: WorkspaceTab[] = tabIds.map((tabId) => ({
    tabId,
    target: TARGETS[tabId]!,
    createdAt: 0,
  }));
  return { kind: "pane", pane: { id, tabIds, focusedTabId, tabs } } as SplitNode;
}

function split(...children: SplitNode[]): SplitNode {
  return {
    kind: "group",
    group: { id: "g", direction: "horizontal", children, sizes: children.map(() => 1) },
  };
}

describe("findChatToWriteIn", () => {
  it("picks the chat used last in the pane, not the first one", () => {
    const root = pane("main", ["chat-1", "chat-2", "files"], "files");
    expect(
      findChatToWriteIn({ root, focusedPaneId: "main" }, { main: ["files", "chat-2", "chat-1"] })
        ?.tabId,
    ).toBe("chat-2");
  });

  it("picks a chat that was never opened here when no other was", () => {
    const root = pane("main", ["terminal", "chat-1"], "terminal");
    expect(findChatToWriteIn({ root, focusedPaneId: "main" }, {})?.tabId).toBe("chat-1");
  });

  it("prefers the chat on screen beside the tab over one behind it", () => {
    const root = split(
      pane("left", ["chat-1", "files"], "files"),
      pane("right", ["chat-2", "chat-3"], "chat-3"),
    );
    expect(
      findChatToWriteIn({ root, focusedPaneId: "left" }, { left: ["files", "chat-1"] })?.tabId,
    ).toBe("chat-3");
  });

  it("takes a new chat that has not started yet", () => {
    const root = pane("main", ["draft", "files"], "files");
    expect(findChatToWriteIn({ root, focusedPaneId: "main" }, {})?.tabId).toBe("draft");
  });

  it("finds none without a chat, and none from a browser tab, which has an address bar", () => {
    const noChat = pane("main", ["files", "terminal"], "files");
    expect(findChatToWriteIn({ root: noChat, focusedPaneId: "main" }, {})).toBeNull();
    const inBrowser = pane("main", ["chat-1", "browser"], "browser");
    expect(findChatToWriteIn({ root: inBrowser, focusedPaneId: "main" }, {})).toBeNull();
  });
});
