import { describe, expect, it } from "vitest";
import type { StreamItem } from "@/types/stream";
import { findQuestionMessageId, splitQuestionLines } from "./question-lines";

const WITHDRAW_ONLY = { withdraw: true, hold: false, answered: false };
const BOTH = { withdraw: true, hold: true, answered: true };

describe("splitQuestionLines", () => {
  it("turns ✖️ lines into withdrawn segments and keeps the Markdown around them", () => {
    const reply = [
      "Folding the pause questions.",
      "",
      '✖️ Q630 → Q653: folded into "When the pause ends"',
      "✖️ Q640: dropped, no longer needed",
      "",
      "❓ **Q653** - **When the pause ends**: resume at once?",
    ].join("\n");
    expect(splitQuestionLines(reply, false, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: "Folding the pause questions." },
      {
        kind: "withdrawn",
        questions: [
          { label: "Q630", replacedBy: "Q653" },
          { label: "Q640", replacedBy: null },
        ],
      },
      { kind: "markdown", text: "❓ **Q653** - **When the pause ends**: resume at once?" },
    ]);
  });

  it("leaves a ✖️ inside a code fence, after a bullet, or on a streaming last line as Markdown", () => {
    const fenced = ["```", "✖️ Q630: dropped", "```"].join("\n");
    expect(splitQuestionLines(fenced, false, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: fenced },
    ]);
    expect(splitQuestionLines("- ✖️ Q630: dropped", false, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: "- ✖️ Q630: dropped" },
    ]);
    expect(splitQuestionLines("Done.\n✖️ Q6", true, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: "Done.\n✖️ Q6" },
    ]);
    expect(splitQuestionLines("Done.\n✖️ Q630: dropped\n", true, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: "Done." },
      { kind: "withdrawn", questions: [{ label: "Q630", replacedBy: null }] },
    ]);
  });

  it("marks a ❓ line another chat has open, and keeps the question readable", () => {
    const asked = "❓ **Q654** - **Storage**: SQLite or Postgres?";
    const reply = ["Passing it on.", "", asked, "", "➡️ SQLite"].join("\n");
    expect(
      splitQuestionLines(reply, false, { ...WITHDRAW_ONLY, elsewhereLines: new Set([asked]) }),
    ).toEqual([
      { kind: "markdown", text: "Passing it on." },
      { kind: "elsewhere", line: asked },
      { kind: "markdown", text: `${asked}\n\n➡️ SQLite` },
    ]);
  });

  it("turns ⏸️ lines into one held group only when the host holds questions", () => {
    const reply = [
      "OK, making a demo page first.",
      "",
      "⏸️ Q742 Q743 Q744: after the demo page",
      "⏸️ Q745: after the build",
    ].join("\n");
    expect(splitQuestionLines(reply, false, BOTH)).toEqual([
      { kind: "markdown", text: "OK, making a demo page first." },
      {
        kind: "held",
        holds: [
          { labels: ["Q742", "Q743", "Q744"], reason: "after the demo page" },
          { labels: ["Q745"], reason: "after the build" },
        ],
      },
    ]);
    // An older host keeps the question open and awaiting, so the line stays the agent's text.
    expect(splitQuestionLines(reply, false, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: reply },
    ]);
  });

  it("turns ✅ lines into one answered list, without the agent's note, only when the host closes them", () => {
    const reply = [
      "Got it.",
      "",
      '✅ Q818 Q819: answered, you said "q828 yes"',
      "✅ Q819 Q820: answered",
      "- ✅ Q821: a bullet is prose",
    ].join("\n");
    expect(splitQuestionLines(reply, false, BOTH)).toEqual([
      { kind: "markdown", text: "Got it." },
      { kind: "answered", labels: ["Q818", "Q819", "Q820"] },
      { kind: "markdown", text: "- ✅ Q821: a bullet is prose" },
    ]);
    // An older host keeps the question open, so the line stays the agent's text.
    expect(splitQuestionLines(reply, false, WITHDRAW_ONLY)).toEqual([
      { kind: "markdown", text: reply },
    ]);
  });

  it("tags each ❓ line whose question is held now, and only those", () => {
    const reply = [
      "Two things.",
      "",
      "❓ **Q742** - **How you land**: dim?",
      "",
      "➡️ the dim",
      "",
      "❓ **Q800** - **Port**: 6769?",
    ].join("\n");
    expect(splitQuestionLines(reply, false, { ...BOTH, heldLabels: new Set(["Q742"]) })).toEqual([
      { kind: "markdown", text: "Two things." },
      { kind: "heldTag", label: "Q742" },
      {
        kind: "markdown",
        text: [
          "❓ **Q742** - **How you land**: dim?",
          "",
          "➡️ the dim",
          "",
          "❓ **Q800** - **Port**: 6769?",
        ].join("\n"),
      },
    ]);
    expect(splitQuestionLines(reply, false, { ...BOTH, heldLabels: new Set() })).toEqual([
      { kind: "markdown", text: reply },
    ]);
  });
});

describe("findQuestionMessageId", () => {
  const reply = (id: string, text: string, at: number): StreamItem => ({
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date(at),
  });

  it("finds the newest reply that asks the label with a ❓ line", () => {
    const items = [
      reply("late", "❓ **Q653** - **Pause**: asked again", 3),
      reply("early", "❓ **Q653** - **Pause**: first ask", 1),
      reply("mention", "✖️ Q630 → Q653: folded, see Q653", 4),
    ];
    expect(findQuestionMessageId(items, "Q653")).toBe("late");
    expect(findQuestionMessageId(items, "Q65")).toBeNull();
  });
});
