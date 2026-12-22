import { describe, expect, test } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { ShellIntent, ViewportSnapshot } from "@/shell-layout/types";
import { ZERO_SAFE_AREA_INSETS } from "@/shell-layout/viewport-model";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import type { NeedsYouChat, NeedsYouSessionInput, OwnerTodoRow } from "../model";
import {
  isWatchColumnRoute,
  listChatsAtWork,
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

/** Working chats by id: when the host last saw activity, and when the agent's turn began. */
function workingSession(
  chats: Record<string, { activity: string; turnStartedAt: string | null }>,
): NeedsYouSessionInput {
  const entries = Object.entries(chats);
  return {
    workspaces: new Map(
      entries.map(([id, { activity }]) => [
        id,
        {
          id,
          name: id,
          title: id,
          status: "running",
          statusEnteredAt: new Date(activity),
        } as WorkspaceDescriptor,
      ]),
    ),
    workspaceAgentActivity: new Map(),
    threadAgents: new Map(
      entries.map(([id]) => [id, { agentIds: [`agent-${id}`], children: [] }]),
    ) as NeedsYouSessionInput["threadAgents"],
    agents: new Map(
      entries.map(([id, { turnStartedAt }]) => [
        `agent-${id}`,
        {
          id: `agent-${id}`,
          turn: turnStartedAt
            ? {
                phase: "open",
                turnId: null,
                startedAt: new Date(turnStartedAt),
                cancellationRequestId: null,
              }
            : { phase: "idle", cancellationRequestId: null },
        } as Agent,
      ]),
    ),
    pendingPermissions: new Map(),
    serverInfo: null,
  };
}

describe("Watch column", () => {
  test("times a working chat from its turn, not from its last activity", () => {
    const at = (activity: string) =>
      listChatsAtWork({
        omen: workingSession({
          subagents: { activity, turnStartedAt: null },
          short: { activity, turnStartedAt: "2026-01-01T08:05:00Z" },
          long: { activity, turnStartedAt: "2026-01-01T08:00:00Z" },
        }),
      });
    const chats = at("2026-01-01T09:00:00Z");
    expect(chats.map((entry) => [entry.workspaceId, entry.runningSince])).toEqual([
      ["long", Date.parse("2026-01-01T08:00:00Z")],
      ["short", Date.parse("2026-01-01T08:05:00Z")],
      ["subagents", null],
    ]);
    // Another streamed step moves only the activity time, so the column has nothing to redraw.
    expect(at("2026-01-01T09:00:01Z")).toEqual(chats);
  });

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
    expect(listWaitingTodos(rows, [chat("a", ["C1"])])).toEqual([rows[0]]);
    // A host that does not count commands leaves its chat asking for something else.
    expect(listWaitingTodos(rows, [chat("a")])).toEqual([]);
  });
});
