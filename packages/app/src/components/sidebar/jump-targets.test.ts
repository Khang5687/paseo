import { describe, expect, it } from "vitest";
import { countOtherWaiting, resolveWaitingWorkspaces } from "./jump-targets";

const ws = (workspaceId: string, serverId = "srv") => ({ serverId, workspaceId });

describe("resolveWaitingWorkspaces", () => {
  it("lists only workspaces waiting on you, the longest wait first", () => {
    expect(
      resolveWaitingWorkspaces([
        { ...ws("new"), statusBucket: "needs_input", statusEnteredAt: new Date(300) },
        { ...ws("busy"), statusBucket: "running", statusEnteredAt: new Date(100) },
        { ...ws("old"), statusBucket: "needs_input", statusEnteredAt: new Date(200) },
      ]),
    ).toEqual([ws("old"), ws("new")]);
  });
});

describe("countOtherWaiting", () => {
  it("leaves out the workspace that is already open", () => {
    expect(countOtherWaiting([ws("a"), ws("b")], ws("a"))).toBe(1);
    expect(countOtherWaiting([ws("a"), ws("b")], null)).toBe(2);
  });
});
