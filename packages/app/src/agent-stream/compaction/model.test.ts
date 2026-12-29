import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SessionState } from "@/stores/session-store";
import type { CompactionItem, StreamItem, UserMessageItem } from "@/types/stream";
import {
  type CompactingAgent,
  describeCompaction,
  endsInCompactionLine,
  isShownByCompactionLine,
  resolveCompactionPhase,
  selectQueueWaitsForCompaction,
  type TimelineEnd,
} from "./model";

const START = new Date("2026-12-24T10:00:00.000Z");

function line(patch: Partial<CompactionItem> = {}): CompactionItem {
  return { kind: "compaction", id: "compaction", timestamp: START, status: "loading", ...patch };
}

function agent(patch: Partial<CompactingAgent>): CompactingAgent {
  return { status: "running", compactingSince: null, ...patch };
}

function said(item: CompactionItem, on: CompactingAgent | undefined, isLastRow = true): string {
  return describeCompaction(item, resolveCompactionPhase({ item, agent: on, isLastRow }), i18n.t);
}

describe("what a compaction line says", () => {
  const compacting = agent({ compactingSince: "2026-12-24T09:59:59.990Z" });

  it("spins while the host compacts", () => {
    expect(said(line(), compacting)).toBe("Compacting...");
  });

  it("spins in the moment the row is here and the host's word is not", () => {
    expect(said(line(), agent({}))).toBe("Compacting...");
  });

  it("does not spin forever for a compaction that died with its process or its host", () => {
    expect(said(line(), agent({ status: "idle" }))).toBe("Compacting didn't finish");
    expect(said(line(), agent({}), false)).toBe("Compacting didn't finish");
    // A later compaction runs: the older open row is still a dead one.
    expect(said(line(), agent({ compactingSince: "2026-12-24T11:00:00.000Z" }), false)).toBe(
      "Compacting didn't finish",
    );
  });

  it("keeps spinning on a host too old to say whether it still compacts", () => {
    expect(said(line(), agent({ compactingSince: undefined, status: "idle" }))).toBe(
      "Compacting...",
    );
  });

  it("says what it saved, and never a number the provider did not give", () => {
    const done = line({ status: "completed", durationMs: 14_000 });
    expect(said({ ...done, preTokens: 248_000, postTokens: 21_000 }, agent({}))).toBe(
      "Context compacted · 248K to 21K tokens · 14s",
    );
    expect(said({ ...done, preTokens: 248_000 }, agent({}))).toBe(
      "Context compacted · from 248K tokens · 14s",
    );
    expect(said({ ...done, postTokens: 21_000 }, agent({}))).toBe("Context compacted · 14s");
    expect(said(line({ status: "completed" }), agent({}))).toBe("Context compacted");
  });

  it("says why it failed, or that it was stopped, without the word compacted", () => {
    const failed = line({ status: "completed", outcome: "failed" });
    expect(said({ ...failed, reason: "Nothing to compact yet" }, agent({}))).toBe(
      "Couldn't compact: Nothing to compact yet",
    );
    expect(said(failed, agent({}))).toBe("Couldn't compact");
    expect(said(line({ status: "completed", outcome: "canceled" }), agent({}))).toBe(
      "Compacting stopped",
    );
  });
});

describe("the reason on a waiting message", () => {
  const compacting = agent({ compactingSince: "2026-12-24T09:59:59.990Z" });

  function waits(on: CompactingAgent, trigger: "manual" | "auto", waitsForTurn: boolean): boolean {
    const session = {
      agents: new Map([["a", on]]),
      agentDetails: new Map(),
      agentStreamHead: new Map([["a", [line({ trigger })]]]),
      agentStreamTail: new Map(),
    } as unknown as SessionState;
    return selectQueueWaitsForCompaction(session, "a", waitsForTurn);
  }

  it("is the compaction when its end sends the message", () => {
    expect(waits(compacting, "manual", true)).toBe(true);
    expect(waits(compacting, "auto", false)).toBe(true);
  });

  it("is not the compaction when the answer or a pause still holds the message", () => {
    expect(waits(compacting, "auto", true)).toBe(false);
    expect(waits({ ...compacting, pausedAt: "2026-12-24T10:00:00Z" }, "manual", false)).toBe(false);
  });
});

describe("the /compact message", () => {
  const message = (text: string, patch: Partial<UserMessageItem> = {}): UserMessageItem => ({
    kind: "user_message",
    id: "message",
    text,
    timestamp: START,
    ...patch,
  });

  it("is left to the line under it", () => {
    expect(isShownByCompactionLine(message("/compact"), line())).toBe(true);
    expect(isShownByCompactionLine(message(" /compact\n"), line({ status: "completed" }))).toBe(
      true,
    );
  });

  it("stays when it says more, or when no line answers it", () => {
    expect(isShownByCompactionLine(message("/compact keep the plan"), line())).toBe(false);
    expect(isShownByCompactionLine(message("/compact"), null)).toBe(false);
    expect(isShownByCompactionLine(message("/compact"), message("next"))).toBe(false);
  });
});

describe("the spinner under the chat", () => {
  const answer: StreamItem = {
    kind: "assistant_message",
    id: "answer",
    text: "Going on.",
    timestamp: START,
  };

  function lineReplacesFooter(input: Partial<TimelineEnd>): boolean {
    return endsInCompactionLine({
      isCompacting: false,
      isTurnActive: true,
      hasCompletedFooter: false,
      latestItem: line(),
      ...input,
    });
  }

  it("makes room for the line while the agent compacts, in any turn", () => {
    expect(lineReplacesFooter({ isCompacting: true })).toBe(true);
    expect(lineReplacesFooter({ isCompacting: true, latestItem: answer })).toBe(true);
  });

  it("stays away after a turn that only compacted", () => {
    const done = line({ status: "completed", trigger: "manual" });
    expect(lineReplacesFooter({ latestItem: done })).toBe(true);
    expect(lineReplacesFooter({ latestItem: done, isTurnActive: false })).toBe(true);
  });

  it("comes back when an answer goes on after its compaction", () => {
    const done = line({ status: "completed", trigger: "auto" });
    expect(lineReplacesFooter({ latestItem: done })).toBe(false);
    expect(lineReplacesFooter({ latestItem: answer })).toBe(false);
  });
});
