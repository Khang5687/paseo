import { describe, expect, it } from "vitest";
import {
  answerTextQuestions,
  applyReplyQuestions,
  mergeAskedQuestions,
  parseTextQuestions,
} from "./text-questions.js";

const AT = "2026-11-27T01:00:00.000Z";
const LATER = "2026-11-27T02:00:00.000Z";

const GRILLING_REPLY = [
  "Two things before I build.",
  "",
  "❓ **Q100** - **Strip icons**: round or square?",
  "Square fits the letter better.",
  "",
  "➡️ square icons with the project letter",
  "",
  "---",
  "",
  "❓ **Q104** - **Sidebar order**: what do I build first?",
  "",
  "➡️ build the project strip first, then last chat,",
  "urgent sort, Opt+Tab, quiet fold",
  "",
  "Goal: ship the sidebar.",
  "Left to do: your answers.",
].join("\n");

describe("parseTextQuestions", () => {
  it("reads label, title, body and the full pick from the grilling format", () => {
    expect(parseTextQuestions(GRILLING_REPLY, AT)).toEqual([
      {
        id: "Q100",
        label: "Q100",
        title: "Strip icons",
        body: "round or square?\nSquare fits the letter better.",
        pick: "square icons with the project letter",
        askedAt: AT,
      },
      {
        id: "Q104",
        label: "Q104",
        title: "Sidebar order",
        body: "what do I build first?",
        pick: "build the project strip first, then last chat,\nurgent sort, Opt+Tab, quiet fold",
        askedAt: AT,
      },
    ]);
  });

  it("accepts looser variants: label inside the bold, no bold, no label, no pick", () => {
    const reply = [
      "❓ **Q7 - Deploy now**: the build is green.",
      "➡️ My pick: yes, deploy",
      "❓ Q8 - Snooze length: until 9:00?",
      "❓ **Which host**: Omen or Mac?",
      "Some detail.",
      "",
      "Goal: something unrelated.",
    ].join("\n");
    const questions = parseTextQuestions(reply, AT);
    expect(
      questions.map(({ id, label, title, body, pick }) => ({ id, label, title, body, pick })),
    ).toEqual([
      {
        id: "Q7",
        label: "Q7",
        title: "Deploy now",
        body: "the build is green.",
        pick: "yes, deploy",
      },
      { id: "Q8", label: "Q8", title: "Snooze length", body: "until 9:00?", pick: null },
      {
        id: "t:which host",
        label: null,
        title: "Which host",
        body: "Omen or Mac?\nSome detail.",
        pick: null,
      },
    ]);
  });

  it("ignores a ❓ that does not start the line", () => {
    expect(parseTextQuestions("I wonder ❓ **Q1** - **x**: y\n  ❓ **Q2** - **z**: w", AT)).toEqual(
      [],
    );
  });
});

describe("mergeAskedQuestions", () => {
  it("replaces a question asked again and keeps the others in asked order", () => {
    const first = parseTextQuestions("❓ **Q1** - **A**: a\n❓ **Q2** - **B**: b", AT);
    const again = parseTextQuestions("❓ **Q1** - **A again**: a2", LATER);
    expect(mergeAskedQuestions(first, again).map((q) => [q.id, q.title])).toEqual([
      ["Q2", "B"],
      ["Q1", "A again"],
    ]);
  });
});

describe("answerTextQuestions", () => {
  const older = parseTextQuestions("❓ **Q1** - **Old**: o\n❓ **Free**: no label", AT);
  const newer = parseTextQuestions("❓ **Q2** - **New**: n\n❓ **Q3** - **Newer**: m", LATER);
  const open = mergeAskedQuestions(older, newer);
  const remaining = (message: string) => answerTextQuestions(open, message).map((q) => q.id);

  it("answers the labels a message names", () => {
    expect(remaining("Q2 (New) yes: the pick\nQ1 b")).toEqual(["Q3"]);
    expect(remaining("q3 a")).toEqual(["Q1", "Q2"]);
    expect(remaining("Q1 a Q2 b")).toEqual(["Q3"]);
    expect(remaining("Q2 Q3 gwr")).toEqual(["Q1"]);
    expect(remaining("Q2, Q3 and Q1: yes")).toEqual([]);
    expect(remaining("Q2 option b\nQ3 the second one")).toEqual(["Q1"]);
    expect(remaining("yes to Q2")).toEqual(["Q1", "Q3"]);
  });

  it("keeps a named question open when the words after its label push back or say nothing", () => {
    expect(remaining("Q2")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining("Q2 why not both?")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining("Q2 yes Q3 idk, research it")).toEqual(["Q1", "Q3"]);
  });

  it("answers a named question with typed words of the owner's own", () => {
    expect(remaining("Q2 I think the layout could be simpler")).toEqual(["Q1", "Q3"]);
    expect(remaining("Q2 a better approach is one list")).toEqual(["Q1", "Q3"]);
    expect(remaining("Q3 round chips first")).toEqual(["Q1", "Q2"]);
  });

  it("answers only the latest reply's questions on a blanket gwr or yes", () => {
    expect(remaining("gwr")).toEqual(["Q1"]);
    expect(remaining("Yes, go ahead")).toEqual(["Q1"]);
    expect(remaining("gwr for all")).toEqual([]);
  });

  it("keeps labelled questions open on a message about something else", () => {
    expect(remaining("Also, can you look at the build log?")).toEqual(["Q1", "Q2", "Q3"]);
    expect(remaining(`yes ${"and a long aside ".repeat(10)}`)).toEqual(["Q1", "Q2", "Q3"]);
  });

  it("answers a question without a label on any message", () => {
    expect(remaining("Also, can you look at the build log?")).not.toContain("t:free");
  });
});

describe("pushback on a named question", () => {
  const open = parseTextQuestions(
    [
      "❓ **Q380** - **Search engine**: SQLite FTS or Tantivy?",
      "➡️ SQLite FTS",
      "❓ **Q386** - **Usage page**: keep it on its own page?",
      "❓ **Q387** - **Language**: tiếng Việt?",
    ].join("\n"),
    AT,
  );
  const remaining = (message: string) => answerTextQuestions(open, message).map((q) => q.id);

  it("answers a label echoed with its title", () => {
    expect(remaining("Q380 yes")).toEqual(["Q386", "Q387"]);
    expect(remaining("Q380 (Search engine) yes: keep it in the daemon")).toEqual(["Q386", "Q387"]);
    expect(remaining("**Q380** Search engine: tantivy")).toEqual(["Q386", "Q387"]);
    expect(remaining("Q387 không")).toEqual(["Q380", "Q386"]);
  });

  it("answers a label echoed with a title that has brackets of its own", () => {
    const box = parseTextQuestions(
      [
        "❓ **Q531** - **Ship #365 (tap recording) in my next build?**: ok?",
        "❓ **Q5** - **Title (x)**: which?",
        "❓ **Q6** - **Pick**: a or b?",
      ].join("\n"),
      AT,
    );
    const left = (message: string) => answerTextQuestions(box, message).map((q) => q.id);
    expect(left("Q531 (Ship #365 (tap recording) in my next build?) yes: Yes: A, ship it")).toEqual(
      ["Q5", "Q6"],
    );
    expect(left("Q531 [Ship [tap] in my next build?] yes")).toEqual(["Q5", "Q6"]);
    expect(left("Q5 (Title (x)) why?")).toEqual(["Q531", "Q5", "Q6"]);
    expect(left("Q6 (b)")).toEqual(["Q531", "Q5"]);
    expect(left("Q6 (Pick) a")).toEqual(["Q531", "Q5"]);
  });

  it("keeps the question open on the owner's pushback", () => {
    const all = ["Q380", "Q386", "Q387"];
    expect(
      remaining(
        "Q380 (Search engine) I think there could be more optimized solutions for a local index. Research",
      ),
    ).toEqual(all);
    expect(
      remaining("Q386 I think Usage and this should be merged? idk challenge my idea"),
    ).toEqual(all);
    expect(remaining("Q380 yes, but wait for the benchmark")).toEqual(all);
  });
});

describe("applyReplyQuestions", () => {
  const open = parseTextQuestions(
    ["❓ **Q1** - **A**: a?", "❓ **Q2** - **B**: b?", "❓ **Which host**: Omen?"].join("\n"),
    AT,
  );

  it("withdraws the named open questions and adds the reply's new ones", () => {
    const reply = ["✖️ Q1 → Q3: folded", "✖️ Q9: never asked", "❓ **Q3** - **C**: c?"].join("\n");
    expect(applyReplyQuestions(open, reply, LATER).map((question) => question.id)).toEqual([
      "Q2",
      "t:which host",
      "Q3",
    ]);
  });

  it("keeps a question the same reply asks again", () => {
    const reply = ["✖️ Q2: dropped", "❓ **Q2** - **B**: b, reworded?"].join("\n");
    const next = applyReplyQuestions(open, reply, LATER);
    expect(next.map((question) => question.id)).toEqual(["Q1", "t:which host", "Q2"]);
    expect(next.at(-1)?.askedAt).toBe(LATER);
  });

  it("changes nothing for a reply without ✖️ or ❓ lines", () => {
    expect(applyReplyQuestions(open, "Done.", LATER)).toEqual(open);
  });
});

describe("✅ answered lines", () => {
  const open = parseTextQuestions(
    ["❓ **Q1** - **A**: a?", "❓ **Q2** - **B**: b?", "❓ **Q3** - **C**: c?"].join("\n"),
    AT,
  );

  it("closes every labelled question it names and ignores an unknown label", () => {
    const reply = ['✅ Q1 Q3: answered, you said "the first and third"', "✅ Q9: never asked"].join(
      "\n",
    );
    expect(applyReplyQuestions(open, reply, LATER).map((question) => question.id)).toEqual(["Q2"]);
  });

  it("keeps a question the same reply asks again", () => {
    const reply = ["✅ Q2: answered", "❓ **Q2** - **B**: b, reworded?"].join("\n");
    const next = applyReplyQuestions(open, reply, LATER);
    expect(next.map((question) => question.id)).toEqual(["Q1", "Q3", "Q2"]);
    expect(next.at(-1)?.askedAt).toBe(LATER);
  });

  it("closes a held question too", () => {
    const held = applyReplyQuestions(open, "⏸️ Q1 Q2: after the demo", AT);
    expect(held.every((question) => question.id === "Q3" || question.hold)).toBe(true);
    expect(applyReplyQuestions(held, "✅ Q1: answered", LATER).map((q) => q.id)).toEqual([
      "Q2",
      "Q3",
    ]);
  });

  it("leaves a ✅ in prose or a bullet alone", () => {
    expect(applyReplyQuestions(open, "- ✅ Q1 done\nTests ✅ Q2 pass", LATER)).toEqual(open);
  });
});

describe("questions on hold", () => {
  const open = parseTextQuestions(
    ["❓ **Q742** - **How you land**: dim?", "❓ **Q743** - **The way back**: back?"].join("\n"),
    AT,
  );
  const HOLD_REPLY = [
    "OK, making a demo page first.",
    "⏸️ Q742 Q743 Q999: after the demo page",
  ].join("\n");

  it("holds every named open question with the reason and ignores an unknown label", () => {
    const next = applyReplyQuestions(open, HOLD_REPLY, LATER);
    expect(next.map((question) => [question.id, question.hold])).toEqual([
      ["Q742", { reason: "after the demo page", heldAt: LATER }],
      ["Q743", { reason: "after the demo page", heldAt: LATER }],
    ]);
    expect(next.map((question) => question.title)).toEqual(["How you land", "The way back"]);
  });

  it("clears the hold when a later reply asks the label again", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    const next = applyReplyQuestions(
      held,
      "Demo ready.\n\n❓ **Q742** - **How you land**: dim?",
      AT,
    );
    expect(next.map((question) => [question.id, question.hold ?? null])).toEqual([
      ["Q743", { reason: "after the demo page", heldAt: LATER }],
      ["Q742", null],
    ]);
  });

  it("keeps a question open and unheld when the same reply holds and asks it", () => {
    const reply = ["⏸️ Q742: later", "❓ **Q742** - **How you land**: now?"].join("\n");
    expect(applyReplyQuestions(open, reply, LATER).every((question) => !question.hold)).toBe(true);
  });

  it("closes a held question when the user answers it by label, not with a blanket yes", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    expect(answerTextQuestions(held, "Q742 yes, the dim").map((question) => question.id)).toEqual([
      "Q743",
    ]);
    expect(answerTextQuestions(held, "yes").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
    expect(answerTextQuestions(held, "gwr for all").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
  });

  it("lets a blanket yes answer the unheld questions beside held ones", () => {
    const held = applyReplyQuestions(open, HOLD_REPLY, LATER);
    const mixed = mergeAskedQuestions(held, parseTextQuestions("❓ **Q800** - **New**: n?", AT));
    expect(answerTextQuestions(mixed, "gwr").map((question) => question.id)).toEqual([
      "Q742",
      "Q743",
    ]);
  });
});
