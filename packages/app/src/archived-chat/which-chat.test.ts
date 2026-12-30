import { describe, expect, it } from "vitest";
import type { ArchivedWorkspace } from "@/archived-workspaces";
import type { WorkspaceRecoveryModel } from "@/workspace-recovery/model";
import {
  chooseArchivedChat,
  keepArchivedChat,
  type ArchivedChatChoice,
  type ArchivedCoverState,
} from "./which-chat";

const HELD: ArchivedWorkspace = {
  key: "host:ws",
  serverId: "host",
  workspaceId: "ws",
  name: "Fix the parser",
  projectName: "paseo",
  projectKey: "project",
  branch: null,
  archivedAt: new Date("2026-12-02T00:00:00.000Z"),
  agents: [
    { id: "latest", title: "Latest", provider: "claude" },
    { id: "older", title: "Older", provider: "claude" },
  ],
};
const GONE: ArchivedCoverState = {
  kind: "recoveryUnavailable",
  hostName: "Local",
  reason: "workspace_directory_missing",
  message: "Gone.",
};

type Phase = Extract<WorkspaceRecoveryModel, { kind: "recoverable" }>["phase"];

function archived(phase: Phase = "ready"): ArchivedCoverState {
  return {
    kind: "archived",
    hostName: "Local",
    recovery: {
      kind: "recoverable",
      phase,
      error: null,
      recovery: {
        kind: "recoverable",
        workspaceId: "ws",
        workspaceName: "Fix the parser",
        action: "unarchive",
        branch: null,
      },
    },
  };
}

const answered = { workspace: HELD, pending: false, failed: false };
const unlisted = { workspace: null, pending: false, failed: false };
const named = { kind: "agent" as const, agentId: "older" };

describe("the chat an archived workspace shows", () => {
  it.each([
    ["the one used last", archived(), null, answered, "latest"],
    ["the one a link named", archived(), named, answered, "older"],
    ["the one a link named, before the host lists any", archived(), named, unlisted, "older"],
    ["the one used last, when the workspace cannot come back", GONE, null, answered, "latest"],
    ["none, when it cannot come back and the host does not list it", GONE, named, unlisted, "none"],
    [
      "none, when it held no chat",
      archived(),
      null,
      { ...answered, workspace: { ...HELD, agents: [] } },
      "none",
    ],
    ["not known yet", archived(), null, { ...unlisted, pending: true }, "looking"],
    ["none, when the host could not say", archived(), null, { ...unlisted, failed: true }, "none"],
    [
      "none, while a failed question is asked again",
      archived(),
      null,
      { ...unlisted, pending: true, failed: true },
      "none",
    ],
  ])("%s", (_, cover, pendingOpenTarget, archive, expected) => {
    const choice = chooseArchivedChat({ cover, pendingOpenTarget, archive });
    expect(choice.kind === "chat" ? choice.chat.agentId : choice.kind).toBe(expected);
  });

  it.each([
    ["unarchiving", "older"],
    ["ready", "none"],
    ["failed", "none"],
  ] as const)("is kept only while it unarchives: %s", (phase, expected) => {
    const last: ArchivedChatChoice = {
      kind: "chat",
      state: archived(),
      chat: { agentId: "older", workspace: HELD },
    };
    const choice = keepArchivedChat(last, { kind: "none" }, archived(phase));
    expect(choice.kind === "chat" ? choice.chat.agentId : choice.kind).toBe(expected);
  });
});
