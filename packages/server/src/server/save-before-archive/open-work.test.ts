import { describe, expect, test } from "vitest";
import { openWork, retireBlock } from "./open-work.js";

// The same cases as agent-home's archive guard (hooks/archive-guard/hook.test.ts), so both read a
// reply the same way.
describe("openWork", () => {
  test("forms of nothing are not work", () => {
    for (const reply of [
      "Left to do: Nothing left.",
      "**Left to do:** none",
      "Left to do\n- Nothing left.",
      "Left to do: -",
      "## Left to do\n\n**Nothing left.**\n",
    ]) {
      expect(openWork(reply)).toEqual([]);
    }
  });

  test("inline items lose a Parked tail", () => {
    expect(openWork("Left to do: you answer Q3. Parked: the rest")).toEqual(["you answer Q3."]);
    expect(openWork("Left to do: Nothing left. Parked: x")).toEqual([]);
  });

  test("the section ends at Parked, Board, a heading or a rule", () => {
    expect(openWork("Left to do\n1. a\nBoard: 1. x")).toEqual(["a"]);
    expect(openWork("Left to do: nothing left\n\n## Next\nstuff")).toEqual([]);
    expect(openWork("Left to do\n\n- a\n\n- b\n---\nmore")).toEqual(["a", "b"]);
  });

  test("the last Left to do wins and prose that mentions it does not count", () => {
    expect(openWork("Left to do\n- old\n\nlater\nLeft to do: Nothing left.")).toEqual([]);
    expect(openWork("what is left to do here is small")).toEqual([]);
  });

  test("every open line counts, the owner's and the agent's alike", () => {
    const reply = [
      "Done: no, because the build runs.",
      "",
      "Goal: ship it.",
      "",
      "Left to do:",
      "- **You:** install the Mac app (C4)",
      "- **Me:** rerun the check after #312 merges",
      "",
      "Parked: icon work",
    ].join("\n");
    expect(openWork(reply)).toEqual([
      "You:** install the Mac app (C4)",
      "Me:** rerun the check after #312 merges",
    ]);
  });
});

describe("retireBlock", () => {
  test("reads Sure: yes and Sure: no", () => {
    expect(retireBlock("RETIRE 3f2a91c4\nSaved: decisions\nSure: yes")).toEqual({
      sure: true,
      sureLine: "yes",
    });
    expect(retireBlock("RETIRE 3f2a91c4\nSure: no, Q12 is still open")).toEqual({
      sure: false,
      sureLine: "no, Q12 is still open",
    });
  });

  test("a reply without a RETIRE line has no block", () => {
    expect(retireBlock("Saved everything.\nSure: yes")).toBeNull();
  });
});
