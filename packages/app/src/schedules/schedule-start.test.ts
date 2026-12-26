import { beforeEach, expect, it } from "vitest";
import { recordVisit, NO_VISITS, type VisitPlace } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { readScheduleStart } from "./schedule-start";

const HOST = "schedule-start-host";
const CHAT: VisitPlace = { kind: "chat", serverId: HOST, workspaceId: "worktree" };

/** The places he opened, then a page that is no place, as Schedules is. */
function came(...places: VisitPlace[]) {
  useVisitStore.setState([...places, null].reduce(recordVisit, NO_VISITS), true);
}

beforeEach(() => {
  const sessions = useSessionStore.getState();
  sessions.initializeSession(HOST, null as never);
  sessions.setWorkspaces(
    HOST,
    new Map(
      [
        { id: "worktree", projectRootPath: "/repo", workspaceDirectory: "/worktrees/fix" },
        { id: "loose", projectRootPath: null, workspaceDirectory: "/tmp/loose" },
      ].map((workspace) => [workspace.id, workspace as WorkspaceDescriptor]),
    ),
  );
  sessions.setAgents(
    HOST,
    new Map([
      [
        "agent",
        {
          id: "agent",
          serverId: HOST,
          provider: "mock",
          model: "asked-for",
          runtimeInfo: { model: "runs-on" },
          thinkingOptionId: "high",
        } as unknown as Agent,
      ],
    ]),
  );
  useWorkspaceLayoutStore.getState().openTab({
    workspaceKey: buildWorkspaceTabPersistenceKey({ serverId: HOST, workspaceId: "worktree" })!,
    target: { kind: "agent", agentId: "agent" },
    intent: "new",
    asTab: true,
  });
});

it("starts with the chat's project folder, not its worktree, and the model its agent runs on", () => {
  came({ kind: "project", viewKey: "p" }, CHAT);
  expect(readScheduleStart()).toEqual({
    serverId: HOST,
    cwd: "/repo",
    provider: "mock",
    model: "runs-on",
    thinkingOptionId: "high",
  });
});

it("takes the effort its agent runs with when the chat saved none", () => {
  const sessions = useSessionStore.getState();
  const agent = sessions.sessions[HOST]!.agents.get("agent")!;
  const runtimeInfo = { ...agent.runtimeInfo!, thinkingOptionId: "low" };
  sessions.setAgents(HOST, new Map([["agent", { ...agent, thinkingOptionId: null, runtimeInfo }]]));
  came(CHAT);
  expect(readScheduleStart()?.thinkingOptionId).toBe("low");
});

it("starts empty when he came from anywhere else", () => {
  came();
  expect(readScheduleStart()).toBeNull();
  came(CHAT, { kind: "board" });
  expect(readScheduleStart()).toBeNull();
  came({ ...CHAT, workspaceId: "loose" });
  expect(readScheduleStart()).toBeNull();
  came({ ...CHAT, serverId: "a host that is gone" });
  expect(readScheduleStart()).toBeNull();
});
