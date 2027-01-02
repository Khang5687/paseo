import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { findLateRows } from "./late-rows";

const rows: StreamItem[] = Array.from({ length: 12 }, (_, index) => ({
  kind: "user_message",
  id: `m${index}`,
  text: "",
  timestamp: new Date(0),
}));
const late = (messageId: string, endId: string) => [
  ...findLateRows({
    rows,
    revealed: { messageId, endId },
    viewportHeight: 200,
    estimateHeight: () => 100,
  }),
];

describe("findLateRows", () => {
  it("leaves the rows one screen below the match for later, up to the rows that were there", () => {
    expect(late("m2", "m8")).toEqual([
      ["m5", 100],
      ["m6", 100],
      ["m7", 100],
    ]);
  });

  it("leaves nothing when the match is among the rows that were there", () => {
    expect(late("m8", "m8")).toEqual([]);
    expect(late("m10", "m8")).toEqual([]);
  });

  it("leaves nothing when the match or the old rows are not in the list", () => {
    expect(late("gone", "m8")).toEqual([]);
    expect(late("m2", "gone")).toEqual([]);
  });
});
