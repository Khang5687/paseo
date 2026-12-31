import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { parsePinStatuses, replyAfterItem } from "./checklist";

function statuses(reply: string, numbers = [1, 2, 3]) {
  return Object.fromEntries(parsePinStatuses(reply, numbers));
}

describe("parsePinStatuses", () => {
  it("reads the agent's numbered report", () => {
    expect(statuses("1 done. 2 done. 3 needs you: which blue do you want?")).toEqual({
      1: "done",
      2: "done",
      3: "needs-you",
    });
  });

  it("reads separators, pin words, runs of numbers and ticks", () => {
    expect(statuses("Pin 1: fixed\n#2 and 3 are done")).toEqual({
      1: "done",
      2: "done",
      3: "done",
    });
    expect(statuses("✅ 1 ✅ 2 ❓ 3")).toEqual({ 1: "done", 2: "done", 3: "needs-you" });
    expect(statuses("1 ✅, 2 ✅, 3 ❓")).toEqual({ 1: "done", 2: "done", 3: "needs-you" });
    expect(statuses("Done: 1, 2\nNeeds you - 3")).toEqual({
      1: "done",
      2: "done",
      3: "needs-you",
    });
  });

  it("does not take 'not done' or 'couldn't' for done", () => {
    expect(statuses("1 not done yet, 2 couldn't change the font")).toEqual({
      1: "needs-you",
      2: "needs-you",
    });
  });

  it("ignores numbers the photo does not have and numbers inside other numbers", () => {
    expect(statuses("4 done. Built 2026 done. 12 fixed", [1, 2])).toEqual({});
  });

  it("takes a number's last status", () => {
    expect(statuses("2 needs you. Later: 2 fixed after all")).toEqual({ 2: "done" });
  });

  it("finds nothing in a reply without a report", () => {
    expect(statuses("I moved the header and changed the colors.")).toEqual({});
  });
});

describe("replyAfterItem", () => {
  const at = new Date(0);
  const items = [
    { kind: "user_message", id: "u1", text: "Fix these", timestamp: at },
    { kind: "assistant_message", id: "a1", text: "1 done.", timestamp: at },
    { kind: "assistant_message", id: "a2", text: "2 needs you.", timestamp: at },
    { kind: "user_message", id: "u2", text: "Next", timestamp: at },
    { kind: "assistant_message", id: "a3", text: "3 done.", timestamp: at },
  ] as StreamItem[];

  it("joins the assistant messages up to your next message", () => {
    expect(replyAfterItem(items, "u1")).toBe("1 done.\n2 needs you.");
    expect(replyAfterItem(items, "u2")).toBe("3 done.");
  });

  it("is empty for a message not loaded", () => {
    expect(replyAfterItem(items, "gone")).toBe("");
  });
});
