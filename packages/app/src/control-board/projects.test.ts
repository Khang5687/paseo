import { describe, expect, it } from "vitest";
import type { NeedsYouChat } from "@/needs-you/model";
import type { WorkingChat } from "./model";
import { findProjectViewKey, groupProjectChats, type BoardProject } from "./projects";
import type { ReadyChat } from "./ready";

const paseo: BoardProject = {
  viewKey: "paseo",
  hosts: [
    { serverId: "omen", projectId: "p-omen" },
    { serverId: "mac", projectId: "p-mac" },
  ],
};
const site: BoardProject = { viewKey: "site", hosts: [{ serverId: "omen", projectId: "p-site" }] };

function waiting(workspaceId: string, serverId: string, projectId: string | null): NeedsYouChat {
  return {
    key: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectId,
    // A name that says another project: membership never reads it.
    projectName: "site",
    title: workspaceId,
    waitingSince: 0,
    questionGroups: [],
    permissions: [],
    waitingCommands: [],
  };
}

function working(workspaceId: string, serverId: string, projectId: string): WorkingChat {
  return {
    key: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectId,
    projectName: null,
    title: workspaceId,
    runningSince: 0,
  };
}

function ready(
  workspaceId: string,
  serverId: string,
  projectId: string,
  kind: ReadyChat["kind"],
): ReadyChat {
  return {
    key: `${serverId}:${workspaceId}`,
    serverId,
    workspaceId,
    projectId,
    projectName: null,
    title: workspaceId,
    kind,
    since: 0,
    unreadAgentIds: [],
    replyAgentId: null,
    error: null,
  };
}

describe("a project on the board", () => {
  it("groups its chats on every host by host and project id, never by name", () => {
    const groups = groupProjectChats(paseo, {
      needYou: [
        waiting("a", "omen", "p-omen"),
        waiting("b", "mac", "p-mac"),
        waiting("c", "omen", "p-site"),
        waiting("d", "omen", null),
        // Same project id on a host the project is not on.
        waiting("e", "pi", "p-omen"),
      ],
      working: [working("w", "mac", "p-mac"), working("x", "omen", "p-site")],
      ready: [
        ready("f", "omen", "p-omen", "finished"),
        ready("g", "mac", "p-mac", "failed"),
        ready("h", "omen", "p-site", "failed"),
      ],
    });
    expect(groups.needYou.map((chat) => chat.workspaceId)).toEqual(["a", "b"]);
    expect(groups.working.map((chat) => chat.workspaceId)).toEqual(["w"]);
    expect(groups.finished.map((chat) => chat.workspaceId)).toEqual(["f"]);
    expect(groups.failed.map((chat) => chat.workspaceId)).toEqual(["g"]);
  });

  it("finds the project a chat's name opens; none for a chat in no project", () => {
    const projects = [site, paseo];
    expect(findProjectViewKey(projects, { serverId: "mac", projectId: "p-mac" })).toBe("paseo");
    expect(findProjectViewKey(projects, { serverId: "omen", projectId: "p-site" })).toBe("site");
    expect(findProjectViewKey(projects, { serverId: "omen", projectId: null })).toBeNull();
    expect(findProjectViewKey(projects, { serverId: "pi", projectId: "p-mac" })).toBeNull();
  });
});
