import { describe, expect, test } from "vitest";
import {
  blockFor,
  blockProblem,
  buildReaderPrompt,
  parseRetireCheck,
  retireBlocks,
  withoutWorkspaceSubagents,
} from "./retire.js";

describe("parseRetireCheck", () => {
  test("reads the three verdicts", () => {
    expect(parseRetireCheck("sure\n")).toEqual({ kind: "sure" });
    expect(
      parseRetireCheck("needs-reader: chat is running; role=manager is never retired"),
    ).toEqual({ kind: "reader", why: "chat is running; role=manager is never retired" });
    expect(parseRetireCheck("needs-reader: no transcript: provider kiro has none")).toEqual({
      kind: "no-transcript",
      why: "provider kiro has none",
    });
  });

  test("anything else is an error, never sure", () => {
    expect(() => parseRetireCheck("")).toThrow('agent-home retire check printed ""');
    expect(() => parseRetireCheck("usage: agent-home retire check")).toThrow();
  });
});

describe("withoutWorkspaceSubagents", () => {
  const why = "chat is idle; 2 open subagents (decide them first): c1 Build; a, c2 Review";
  test("drops the subagent reason when it counts exactly the workspace's subagents", () => {
    expect(withoutWorkspaceSubagents(why, 2)).toBe("chat is idle");
    expect(
      withoutWorkspaceSubagents("1 open subagent (decide them first): c1 Build", 1),
    ).toBeNull();
  });

  test("keeps it when a subagent lives elsewhere", () => {
    expect(withoutWorkspaceSubagents(why, 1)).toBe(why);
    expect(withoutWorkspaceSubagents("cannot ask Paseo for its subagents", 1)).toBe(
      "cannot ask Paseo for its subagents",
    );
  });
});

describe("reader blocks", () => {
  const id = "4f0c9a2e-1111-2222-3333-444444444444";
  test("finds each chat's block and sorts it as the skill does", () => {
    const text = [
      "Read the first chat.",
      "**RETIRE 4f0c9a2e**",
      "Saved: decisions/paseo.md",
      "Questions: none",
      "Subagents: none",
      "**Sure:** yes",
      "Now the second.",
      "RETIRE 0b0b0b0b",
      "Questions: Q12 still open",
      "Sure: yes",
      "RETIRE 0c0c0c0c",
      "Subagents: 0d0d0d0d: keep (parent decides)",
      "Sure: yes",
      "RETIRE 0e0e0e0e",
      "Sure: no, the worktree is dirty",
    ].join("\n");
    const blocks = retireBlocks(text);
    expect(blockProblem(blockFor(blocks, id)!)).toBeNull();
    expect(blockProblem(blockFor(blocks, "0b0b0b0b-x")!)).toBe(
      "has a question still open: Q12 still open",
    );
    expect(blockProblem(blockFor(blocks, "0c0c0c0c-x")!)).toBe(
      "keeps a subagent: 0d0d0d0d: keep (parent decides)",
    );
    expect(blockProblem(blockFor(blocks, "0e0e0e0e-x")!)).toBe(
      "says Sure: no, the worktree is dirty",
    );
    expect(blockFor(blocks, "99999999-x")).toBeNull();
  });

  test("the template lines in the prompt are not blocks", () => {
    const prompt = buildReaderPrompt([
      {
        agentId: id,
        name: "Fork build",
        why: "newest reply lists open work",
        subagentsInWorkspace: 0,
      },
    ]);
    expect(prompt.startsWith("Chat retire reader (a job from")).toBe(true);
    expect(retireBlocks(prompt).size).toBe(0);
  });
});
