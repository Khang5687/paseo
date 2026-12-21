import { describe, expect, it } from "vitest";
import { latestReplyNow } from "./now";

function reply(text: string, timestamp: string) {
  return { item: { type: "assistant_message", text }, timestamp };
}

describe("latestReplyNow", () => {
  it("takes the newest reply that has a Goal or Left to do, skipping short ones", () => {
    const entries = [
      reply("Goal: old goal\n\nLeft to do\n- old item", "2026-12-20T09:00:00Z"),
      reply(
        "Goal: **ship the page**\n\nLeft to do\n- build it (agent)\n- Q536 (you)",
        "2026-12-20T10:00:00Z",
      ),
      {
        item: { type: "user_message", text: "Goal: not the manager" },
        timestamp: "2026-12-20T10:30:00Z",
      },
      reply("Noted for the full report.", "2026-12-20T11:00:00Z"),
    ];
    expect(latestReplyNow(entries)).toEqual({
      goal: "ship the page",
      left: [
        { key: "build it (agent)#1", text: "build it (agent)" },
        { key: "Q536 (you)#1", text: "Q536 (you)" },
      ],
      at: new Date("2026-12-20T10:00:00Z"),
    });
  });

  it("is null when no reply has those lines", () => {
    expect(latestReplyNow([reply("Done.", "2026-12-20T10:00:00Z")])).toBeNull();
  });
});
