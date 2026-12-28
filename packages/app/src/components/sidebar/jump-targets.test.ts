import { describe, expect, it } from "vitest";
import { listOtherWaiting, resolveWaitingWorkspaces } from "./jump-targets";

const ws = (workspaceId: string, serverId = "srv") => ({ serverId, workspaceId });

describe("resolveWaitingWorkspaces", () => {
  it("lists only workspaces waiting on you, the longest wait first", () => {
    expect(
      resolveWaitingWorkspaces([
        { ...ws("new"), statusBucket: "needs_input", statusEnteredAt: new Date(300) },
        { ...ws("busy"), statusBucket: "running", statusEnteredAt: new Date(100) },
        {
          ...ws("old"),
          statusBucket: "needs_input",
          statusEnteredAt: new Date(200),
          commandsOnly: true,
        },
      ]),
    ).toEqual([
      { ...ws("old"), commandsOnly: true },
      { ...ws("new"), commandsOnly: false },
    ]);
  });
});

describe("listOtherWaiting", () => {
  it("leaves out the workspace that is already open, unless another chat there asks", () => {
    expect(listOtherWaiting([ws("a"), ws("b")], ws("a"), false)).toEqual([ws("b")]);
    expect(listOtherWaiting([ws("a"), ws("b")], ws("a"), true)).toEqual([ws("a"), ws("b")]);
    expect(listOtherWaiting([ws("b")], ws("a"), false)).toEqual([ws("b")]);
    expect(listOtherWaiting([ws("a"), ws("b")], null, false)).toEqual([ws("a"), ws("b")]);
  });
});
