import { describe, expect, it, vi } from "vitest";
import { planTimelineCatchUpAfter, planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import {
  checkMessageDelivery,
  findMessageDelivery,
  isUnknownDeliveryOutcome,
  type DeliveryCheckClient,
  type DeliveryCheckPage,
} from "./delivery";

type Page = DeliveryCheckPage;
type Entry = Page["entries"][number];

function userRow(messageId: string, seq: number): Entry {
  return {
    provider: "claude",
    item: { type: "user_message", text: "hello", messageId },
    timestamp: "2026-12-12T00:00:00.000Z",
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function toolRow(seq: number): Entry {
  return {
    provider: "claude",
    item: { type: "assistant_message", text: `step ${seq}` },
    timestamp: "2026-12-12T00:00:00.000Z",
    seqStart: seq,
    seqEnd: seq,
    sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
    collapsed: [],
  };
}

function page(entries: Entry[], hasNewer = false): Page {
  const last = entries.at(-1);
  return {
    entries,
    hasNewer,
    endCursor: last ? { epoch: "e1", seq: last.seqEnd } : null,
  };
}

const input = { agentId: "agent", clientMessageId: "msg-1", since: { epoch: "e1", seq: 10 } };

describe("isUnknownDeliveryOutcome", () => {
  it("is true only for a send whose answer was lost after it left", () => {
    expect(isUnknownDeliveryOutcome(Object.assign(new Error("x"), { outcome: "unknown" }))).toBe(
      true,
    );
    expect(isUnknownDeliveryOutcome(new Error("Transport not connected"))).toBe(false);
    expect(isUnknownDeliveryOutcome({ outcome: "unknown" })).toBe(false);
  });
});

describe("findMessageDelivery", () => {
  it("finds the message in the history after the point the app had when it sent", async () => {
    const fetchAgentTimeline = vi
      .fn<DeliveryCheckClient["fetchAgentTimeline"]>()
      .mockResolvedValueOnce(page([toolRow(11), toolRow(12)], true))
      .mockResolvedValueOnce(page([userRow("msg-1", 13), toolRow(14)]));

    await expect(findMessageDelivery({ fetchAgentTimeline }, input)).resolves.toBe("delivered");
    expect(fetchAgentTimeline.mock.calls.map(([, options]) => options)).toEqual([
      planTimelineCatchUpAfter({ epoch: "e1", seq: 10 }),
      planTimelineCatchUpAfter({ epoch: "e1", seq: 12 }),
    ]);
  });

  it("says missing when no turn took the message in the history", async () => {
    const row = userRow("msg-1", 11);
    const fetchAgentTimeline = vi
      .fn<DeliveryCheckClient["fetchAgentTimeline"]>()
      .mockResolvedValue(
        page([{ ...row, item: { ...row.item, returned: true } as Entry["item"] }]),
      );

    await expect(findMessageDelivery({ fetchAgentTimeline }, input)).resolves.toBe("missing");
  });

  it("says missing when the host's history has no such message", async () => {
    const fetchAgentTimeline = vi
      .fn<DeliveryCheckClient["fetchAgentTimeline"]>()
      .mockResolvedValue(page([userRow("other", 11)]));

    await expect(findMessageDelivery({ fetchAgentTimeline }, input)).resolves.toBe("missing");
  });

  it("says queued when the agent's queue holds the message", async () => {
    const fetchAgentTimeline = vi.fn<DeliveryCheckClient["fetchAgentTimeline"]>();

    await expect(
      findMessageDelivery({ fetchAgentTimeline, queueHolds: async () => true }, input),
    ).resolves.toBe("queued");
    expect(fetchAgentTimeline).not.toHaveBeenCalled();
  });

  it("reads the latest turns when the app had no history for the agent", async () => {
    const fetchAgentTimeline = vi
      .fn<DeliveryCheckClient["fetchAgentTimeline"]>()
      .mockResolvedValue(page([userRow("msg-1", 1)], true));

    await expect(
      findMessageDelivery({ fetchAgentTimeline }, { ...input, since: null }),
    ).resolves.toBe("delivered");
    expect(fetchAgentTimeline).toHaveBeenCalledWith("agent", planTimelineTailFetch());
  });
});

describe("checkMessageDelivery", () => {
  it("asks again on the next connection when the check itself loses the connection", async () => {
    const fetchAgentTimeline = vi
      .fn<DeliveryCheckClient["fetchAgentTimeline"]>()
      .mockRejectedValueOnce(new Error("Transport closed"))
      .mockResolvedValueOnce(page([userRow("msg-1", 11)]));
    const waitForClient = vi.fn(async () => ({ fetchAgentTimeline }));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(checkMessageDelivery({ waitForClient }, input)).resolves.toBe("delivered");
    expect(waitForClient).toHaveBeenCalledTimes(2);
  });

  it("says missing when the host does not come back in time", async () => {
    let now = 0;
    const waitForClient = vi.fn(async (timeoutMs: number) => {
      now += timeoutMs;
      return null;
    });

    await expect(
      checkMessageDelivery({ waitForClient, now: () => now }, input, 60_000),
    ).resolves.toBe("missing");
    expect(waitForClient).toHaveBeenCalledWith(60_000);
  });
});
