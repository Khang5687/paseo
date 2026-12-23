import { describe, expect, test } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { ZERO_SAFE_AREA_INSETS } from "@/shell-layout/viewport-model";
import type { NeedsYouChat, OwnerTodoRow } from "../model";
import {
  isWatchColumnRoute,
  listWaitingTodos,
  resolveViewportBesideWatchColumn,
  splitOpenChat,
} from "./model";

function viewport(width: number): ViewportSnapshot {
  return {
    width,
    height: 1000,
    safeArea: ZERO_SAFE_AREA_INSETS,
    topBand: null,
    divisions: [],
    verticalBarEdge: "none",
    verticalBar: null,
    occlusions: [],
    fontScale: 1,
  };
}

function intent(overrides: Partial<ShellIntent> = {}): ShellIntent {
  return {
    chromeEnabled: true,
    focusMode: false,
    leadingWantedDocked: true,
    leadingPreferredWidth: 320,
    trailingWantedOpen: true,
    trailingPreferredWidth: 320,
    trailingMinWidth: 240,
    centerMinWidth: 0,
    activeOverlay: "none",
    floatingHeaderEligible: true,
    hasTopLeftWindowControls: false,
    leadingUsageItemShown: false,
    consumesWideTopInset: true,
    ...overrides,
  };
}

function chat(id: string, waitingCommands: string[] = []): NeedsYouChat {
  return {
    key: `omen:${id}`,
    serverId: "omen",
    workspaceId: id,
    projectId: null,
    projectName: null,
    title: id,
    waitingSince: null,
    questionGroups: [],
    permissions: [],
    waitingCommands,
  };
}

function todo(workspaceId: string, id: string, commands?: string[]): OwnerTodoRow {
  return {
    key: `${workspaceId}:${id}`,
    serverId: "omen",
    workspaceId,
    agentId: "agent",
    projectName: null,
    title: workspaceId,
    cwd: "/repo",
    todo: { id, commands: commands?.map((label) => ({ label })) } as AgentOwnerTodo,
  };
}

describe("Watch column", () => {
  test("takes its width from the shell in a window of 1700 and up", () => {
    expect(resolveViewportBesideWatchColumn(viewport(1699), intent())).toBeNull();
    expect(resolveViewportBesideWatchColumn(viewport(1700), intent())?.width).toBe(1280);
    expect(resolveViewportBesideWatchColumn(viewport(2560), intent())?.width).toBe(2140);
  });

  test("hides while the sidebar and the Explorer leave the chat under 640", () => {
    const wideExplorer = intent({ trailingPreferredWidth: 700 });
    expect(resolveViewportBesideWatchColumn(viewport(1920), wideExplorer)).toBeNull();
    const explorerClosed = intent({ trailingPreferredWidth: 700, trailingWantedOpen: false });
    expect(resolveViewportBesideWatchColumn(viewport(1920), explorerClosed)?.width).toBe(1500);
  });

  test("stays away in focus mode and on a page without the app chrome", () => {
    expect(
      resolveViewportBesideWatchColumn(viewport(1920), intent({ focusMode: true })),
    ).toBeNull();
    expect(
      resolveViewportBesideWatchColumn(viewport(1920), intent({ chromeEnabled: false })),
    ).toBeNull();
  });

  test("sits beside chats only", () => {
    expect(isWatchColumnRoute("/h/omen/workspace/wks_1")).toBe(true);
    expect(isWatchColumnRoute("/new")).toBe(true);
    for (const other of ["/needs-you", "/board", "/settings/appearance", "/project/omen/repo"]) {
      expect(isWatchColumnRoute(other)).toBe(false);
    }
  });

  test("the chat being read is not among the cards", () => {
    const chats = [chat("a"), chat("b")];
    expect(splitOpenChat(chats, "omen:b")).toEqual({ openChat: chats[1], others: [chats[0]] });
    expect(splitOpenChat(chats, null)).toEqual({ openChat: null, others: chats });
  });

  test("lists only the to-dos that make a listed chat wait", () => {
    const rows = [todo("a", "run", ["C1"]), todo("a", "plain"), todo("b", "run", ["C2"])];
    expect(listWaitingTodos(rows, [chat("a", ["C1"])], null)).toEqual([rows[0]]);
    // A host that does not count commands leaves its chat asking for something else.
    expect(listWaitingTodos(rows, [chat("a")], null)).toEqual([]);
  });

  test("keeps another chat's old command, which makes no chat wait", () => {
    const aged = (row: OwnerTodoRow) => ({ ...row, todo: { ...row.todo, old: true } });
    const rows = [aged(todo("a", "run", ["C1"])), aged(todo("a", "plain")), todo("b", "x", ["C2"])];
    expect(listWaitingTodos(rows, [], null)).toEqual([rows[0]]);
    expect(listWaitingTodos(rows, [], chat("a").key)).toEqual([]);
  });
});
