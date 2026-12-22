import { describe, expect, it } from "vitest";
import type { Agent } from "@/stores/session-store";
import { readStreetCrew } from "./street-crew";

function agent(id: string, patch: Partial<Agent>): [string, Agent] {
  return [
    id,
    {
      id,
      serverId: "host",
      workspaceId: "w1",
      parentAgentId: null,
      labels: {},
      status: "idle",
      ...patch,
    } as Agent,
  ];
}

describe("readStreetCrew", () => {
  it("counts running subagents under their chat and calls its agent a manager", () => {
    const agents = new Map([
      agent("root", {}),
      agent("a", { parentAgentId: "root", status: "running" }),
      agent("b", { parentAgentId: "root", status: "running" }),
      agent("done", { parentAgentId: "root" }),
      agent("gone", { parentAgentId: "root", status: "running", archivedAt: new Date() }),
    ]);
    const crew = readStreetCrew({ host: { agents } });
    expect([...crew.helpers]).toEqual([["host:w1", 2]]);
    expect([...crew.managers]).toEqual(["host:w1"]);
  });

  it("knows a manager by its label, and never by a subagent's", () => {
    const agents = new Map([
      agent("boss", { labels: { role: "manager" } }),
      agent("other", { workspaceId: "w2" }),
      agent("sub", { workspaceId: "w2", parentAgentId: "other", labels: { role: "main" } }),
    ]);
    expect([...readStreetCrew({ host: { agents } }).managers]).toEqual(["host:w1"]);
  });

  it("flies a drone for each scheduled run at work", () => {
    const labels = { "paseo.schedule-id": "s1" };
    const agents = new Map([
      agent("runs", { labels, status: "running" }),
      agent("ran", { labels }),
    ]);
    expect(readStreetCrew({ host: { agents } }).drones).toBe(1);
  });
});
