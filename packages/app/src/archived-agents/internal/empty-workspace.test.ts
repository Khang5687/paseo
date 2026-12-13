import { describe, expect, it } from "vitest";
import { workspaceHasLiveAgent } from "./empty-workspace";

const archivedAt = new Date("2026-11-29T10:00:00Z");

describe("workspaceHasLiveAgent", () => {
  it("is false when every agent of the workspace is archived", () => {
    const agents = [
      { workspaceId: "ws-1", archivedAt, background: false },
      { workspaceId: "ws-1", archivedAt, background: false },
    ];
    expect(workspaceHasLiveAgent(agents, "ws-1")).toBe(false);
  });

  it("is true while one agent of the workspace is not archived", () => {
    const agents = [
      { workspaceId: "ws-1", archivedAt, background: false },
      { workspaceId: "ws-1", archivedAt: null, background: false },
    ];
    expect(workspaceHasLiveAgent(agents, "ws-1")).toBe(true);
  });

  it("ignores live agents of other workspaces", () => {
    const agents = [
      { workspaceId: "ws-1", archivedAt, background: false },
      { workspaceId: "ws-2", archivedAt: null, background: false },
    ];
    expect(workspaceHasLiveAgent(agents, "ws-1")).toBe(false);
  });

  it("ignores hidden background agents, which the sidebar does not show", () => {
    const agents = [
      { workspaceId: "ws-1", archivedAt, background: false },
      { workspaceId: "ws-1", archivedAt: null, background: true },
    ];
    expect(workspaceHasLiveAgent(agents, "ws-1")).toBe(false);
  });
});
