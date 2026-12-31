import { describe, expect, it } from "vitest";
import { createUserMessage } from "@/types/stream";
import { findLiveSendCopyNotes, findTimelineSendCopyNotes } from "@/timeline/send-copy-diagnostics";

const hostRow = (clientMessageId: string, seq: number) =>
  createUserMessage({
    clientMessageId,
    messageId: clientMessageId,
    text: "text stays out of the notes",
    timestamp: new Date(1000),
    timelineCursor: { epoch: "epoch-1", seq, anchorSeq: seq },
  });

describe("findTimelineSendCopyNotes", () => {
  const base = {
    agentId: "agent-1",
    path: "tail-reset",
    previousCursor: { epoch: "epoch-1", endSeq: 40 },
    head: [],
  };

  it("notes a send acknowledged with no row and a host row the cursor already covered", () => {
    const notes = findTimelineSendCopyNotes({
      ...base,
      sendingClientMessageIds: ["dropped", "missed", "caught-up", "someone-else"],
      acknowledgedClientMessageIds: ["dropped", "missed", "caught-up", "not-mine"],
      tail: [hostRow("missed", 12), hostRow("caught-up", 41)],
    });

    expect(notes).toEqual([
      {
        outcome: "dropped_without_host_row",
        agentId: "agent-1",
        clientMessageId: "dropped",
        path: "tail-reset",
        cursorEpoch: "epoch-1",
        cursorEndSeq: 40,
      },
      {
        outcome: "host_row_missed_live",
        agentId: "agent-1",
        clientMessageId: "missed",
        path: "tail-reset",
        seq: 12,
        epoch: "epoch-1",
        cursorEpoch: "epoch-1",
        cursorEndSeq: 40,
      },
    ]);
    expect(JSON.stringify(notes)).not.toContain("text stays out");
  });
});

describe("findLiveSendCopyNotes", () => {
  it("notes a live row for one of this client's sends that matched no local copy", () => {
    const userEvent = (clientMessageId: string, seq: number) => ({
      event: {
        type: "timeline" as const,
        provider: "claude" as const,
        item: { type: "user_message" as const, text: "hi", clientMessageId },
      },
      seq,
      epoch: "epoch-1",
      timestamp: new Date(1000),
    });

    const notes = findLiveSendCopyNotes({
      agentId: "agent-1",
      events: [userEvent("unmatched", 7784), userEvent("matched", 7785), userEvent("other", 7786)],
      sendingClientMessageIds: ["unmatched", "matched"],
      acknowledgedClientMessageIds: ["matched"],
      previousCursor: { epoch: "epoch-1", endSeq: 7783 },
    });

    expect(notes).toEqual([
      {
        outcome: "live_row_unmatched",
        agentId: "agent-1",
        clientMessageId: "unmatched",
        path: "live",
        seq: 7784,
        epoch: "epoch-1",
        cursorEpoch: "epoch-1",
        cursorEndSeq: 7783,
      },
    ]);
  });
});
