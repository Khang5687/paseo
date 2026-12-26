import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  oneof,
  property,
  record,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { openWork, replyNow, retireBlock } from "./reply-sections.js";

const leftItem = constantFrom("Me: rerun the check", "You: answer Q3", "Me: fix `npm test`").map(
  (text) => ({ item: text, lines: [`- ${text}`] }),
);
const commandToRun = record({
  number: integer({ min: 1, max: 99 }),
  bold: constantFrom("", "**"),
  indent: constantFrom("", "  "),
  fence: constantFrom("```", "~~~~"),
  code: array(constantFrom("agent-home update", "- not an item", "Goal: not a goal", "", "``"), {
    minLength: 1,
    maxLength: 4,
  }),
}).map(({ number, bold, indent, fence, code }) => ({
  item: null,
  lines: [
    `${bold}C${number}: updates the Omen${bold}`,
    `${indent}${fence}bash`,
    ...code.map((line) => `${indent}${line}`),
    `${indent}${fence}`,
  ],
}));

test("rule: the project page's Left line is what is left, never a command or its code marks", () => {
  assertProperty(
    property(array(oneof(leftItem, commandToRun), { maxLength: 6 }), (blocks) => {
      const reply = ["Goal: ship it.", "", "Left to do:", ...blocks.flatMap(({ lines }) => lines)];
      expect(replyNow(reply.join("\n"))).toEqual({
        goal: "ship it.",
        left: blocks.flatMap(({ item }) => (item === null ? [] : [item])),
      });
    }),
  );
});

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

describe("replyNow", () => {
  test("reads the last Goal line and every Left to do item without bold marks", () => {
    const reply = [
      "Done: no, because the build runs.",
      "",
      "**Goal:** ship the project page.",
      "",
      "Left to do:",
      "- **You:** install the Mac app (C4)",
      "- **Me:** rerun the check after #312 merges",
      "",
      "Parked: icon work",
    ].join("\n");
    expect(replyNow(reply)).toEqual({
      goal: "ship the project page.",
      left: ["You: install the Mac app (C4)", "Me: rerun the check after #312 merges"],
    });
  });

  test("a reply with neither section says nothing, one with Nothing left says no items", () => {
    expect(replyNow("Noted for the full report.")).toBeNull();
    expect(replyNow("Goal: ship it.\n\nLeft to do: Nothing left.")).toEqual({
      goal: "ship it.",
      left: [],
    });
    expect(replyNow("Left to do\n- a")).toEqual({ goal: null, left: ["a"] });
  });

  test("a command under Left to do stays out, one still being written too", () => {
    const reply = ["Left to do:", "- You: run C91", "C91: updates the Omen", "```bash", "make"];
    expect(replyNow(reply.join("\n"))?.left).toEqual(["You: run C91"]);
    expect(replyNow([...reply, "```", "- Me: check it"].join("\n"))?.left).toEqual([
      "You: run C91",
      "Me: check it",
    ]);
  });

  test("the last Goal line wins", () => {
    expect(replyNow("Goal: old\n\nmore\n\nGoal: new")?.goal).toBe("new");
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
