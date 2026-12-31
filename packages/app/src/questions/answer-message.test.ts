import {
  array,
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  nat,
  oneof,
  option,
  property,
  record,
  string,
} from "fast-check";
import { describe, expect, it } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { toKeptAnswer } from "@getpaseo/protocol/question-answer-line";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";
import { en } from "@/i18n/resources/en";
import {
  answerAfterChange,
  answerInWords,
  answerOnCard,
  buildAnswerMessage,
  buildCopyAnswersText,
  isQuestionAnswered,
  openQuestionsPillText,
  resolveAnswer,
  togglePick,
} from "./answer-message";

function question(
  id: string,
  title: string,
  pick: string | null,
  label: string | null = id,
): AgentOpenQuestion {
  return { id, label, title, body: "", pick, askedAt: "2026-11-27T00:00:00.000Z" };
}

const questions = [
  question("Q100", "Strip icons", "square icons with the project letter"),
  question("Q101", "Needs you icon", "top of the rail"),
  question("Q104", "Sidebar order", "newest first"),
];

// The real English words, filled in the way i18next does.
const t = (
  key: "questions.pill" | "questions.pillShort" | "questions.pillNotSent",
  { count }: { count: number },
) => {
  const name = key.slice("questions.".length) as "pill" | "pillShort" | "pillNotSent";
  const form = count === 1 ? "one" : "other";
  return en.questions[`${name}_${form}` as const].replace("{{count}}", String(count));
};

it("rule: what goes out is the pick while it is lit and my words, on any of my devices, and my files stay on the card", () => {
  const file = { id: "u1", fileName: "order.png", mimeType: "image/png", size: 3, path: "/u1" };
  const tap = oneof(
    constant({ does: "pick" as const }),
    constant({ does: "change" as const }),
    constantFrom("round", "để sau", "🙂").map((text) => ({ does: "types" as const, text })),
  );
  assertProperty(
    property(array(tap, { minLength: 1, maxLength: 8 }), boolean(), (taps, withFile) => {
      const files = withFile ? [file] : [];
      let card: AgentQuestionAnswer = { pick: false, text: "", files, updatedAt: 0 };
      let isPicked = false;
      let words = "";
      /** The words he left when he took the pick back were an addition to it. */
      let isLeftOver = false;
      for (const [index, did] of taps.entries()) {
        const before = card;
        const saved = { updatedAt: index + 1 };
        if (did.does === "types") {
          card = { ...answerInWords(card, did.text), ...saved };
          words = did.text;
          isLeftOver = false;
        } else if (did.does === "pick") {
          card = { ...togglePick(card), ...saved };
          isPicked = !isPicked;
          isLeftOver = !isPicked && words !== "";
        } else {
          const cleared = answerAfterChange(card);
          if (cleared) card = { ...cleared, ...saved };
          isLeftOver ||= isPicked && words !== "";
          isPicked = false;
        }
        expect(card.files).toEqual(files);
        // This device against the host's older copy, and another device's older copy against it.
        for (const shown of [card, resolveAnswer(card, before), resolveAnswer(before, card)]) {
          const lines = buildAnswerMessage([question("Q1", "Shape", "square")], () => shown, true);
          expect(shown?.text).toBe(words);
          if (!isPicked && (words === "" || isLeftOver)) {
            expect(lines).toBeNull();
            continue;
          }
          const sent = [
            isPicked ? 'go with the agent\'s pick "square"' : null,
            isPicked && words ? `, and in my own words: ${words}` : words,
            withFile ? " [files: order.png]" : null,
          ];
          expect(lines?.text).toBe(`Q1 (Shape) ${sent.join("")}`);
          expect(lines?.files).toEqual(files);
        }
      }
    }),
  );
});

describe("the pill above the composer", () => {
  it("says how many answers nobody sent, then how many questions are open", () => {
    const answers: Record<string, AgentQuestionAnswer> = {
      Q100: { pick: true, text: "", updatedAt: 1 },
      Q101: { pick: false, text: "half", draft: true, updatedAt: 1 },
    };
    expect(openQuestionsPillText(questions, (entry) => answers[entry.id], t)).toBe(
      "2 answers not sent · 3 open questions",
    );
    expect(openQuestionsPillText(questions, () => undefined, t)).toBe(
      "3 open questions · Q100 · Q101 · Q104",
    );
    expect(openQuestionsPillText(questions, () => undefined, t, { isShort: true })).toBe(
      "3 questions",
    );
  });
});

it("rule: with the questions closed, the pill still says how many of his answers are not sent", () => {
  const answer = oneof(
    constant(undefined),
    record(
      {
        pick: boolean(),
        text: oneof(constantFrom("", "  ", "\n", "🙂", "để sau", "x".repeat(300)), string()),
        draft: boolean(),
        updatedAt: nat(),
      },
      { requiredKeys: ["pick", "text", "updatedAt"] },
    ),
  );
  const card = record({ label: option(nat().map((n) => `Q${n}`)), answer });
  assertProperty(
    property(array(card, { minLength: 1, maxLength: 12 }), (cards) => {
      const asked = cards.map(({ label }, index) => question(String(index), "Title", null, label));
      const pill = openQuestionsPillText(asked, (entry) => cards[Number(entry.id)].answer, t);
      const written = cards.filter(({ answer: given }) => given?.pick || given?.text.trim());
      const says = pill.match(/^(\d+) answers? not sent/);
      expect(says ? Number(says[1]) : 0).toBe(written.length);
      expect(pill).toContain(`${cards.length} open question`);
    }),
  );
});

describe("buildAnswerMessage", () => {
  it("writes one line per answered card with the title and the pick's own words", () => {
    const answers: Record<string, AgentQuestionAnswer> = {
      Q100: { pick: false, text: "round, like the avatars", updatedAt: 1 },
      Q104: {
        pick: true,
        text: "",
        updatedAt: 1,
        files: [{ id: "u1", fileName: "order.png", mimeType: "image/png", size: 3, path: "/u1" }],
      },
    };
    const message = buildAnswerMessage(questions, (entry) => answers[entry.id], true);
    expect(message?.text).toBe(
      [
        "Q100 (Strip icons) round, like the avatars",
        'Q104 (Sidebar order) go with the agent\'s pick "newest first" [files: order.png]',
      ].join("\n"),
    );
    // The skipped card stays open: the message does not name it.
    expect(message?.questionIds).toEqual(["Q100", "Q104"]);
    expect(message?.files.map((file) => file.id)).toEqual(["u1"]);
  });

  describe("spoken answers", () => {
    const said: AgentQuestionAnswer = { pick: false, text: "round", spoken: true, updatedAt: 1 };
    const typed: AgentQuestionAnswer = { pick: false, text: "round", updatedAt: 1 };
    const send = (...answers: AgentQuestionAnswer[]) =>
      buildAnswerMessage(
        questions.slice(0, answers.length),
        (entry) => answers[questions.indexOf(entry)],
        true,
      );

    it("tells the agent which answers may be misheard, and copies the plain words", () => {
      expect(send(typed, typed)?.agentText).toBe(send(typed, typed)?.text);

      const all = send(said, said);
      expect(all?.agentText).toBe(wrapSpokenInput(all?.text ?? "", "dictation"));

      const mixed = send(typed, said);
      const label = questions[1].label ?? "";
      expect(mixed?.agentText).toContain(`misheard or missing: ${label}.`);
      expect(mixed?.text).toBe(send(typed, typed)?.text);
    });

    const typedWhenLabelled = (entry: AgentOpenQuestion) => (entry.label ? typed : said);
    it("names one without a label by its place, never by a title that can name a question", () => {
      const message = buildAnswerMessage(
        [question("Q1", "Font", null), question("t:same", "Same as Q3?", null, null)],
        typedWhenLabelled,
        true,
      );
      expect(message?.agentText.split("<instruction>")[1]).toContain(": answer 2.");
      expect(message?.agentText.split("<instruction>")[1]).not.toContain("Q3");
    });

    it("stay marked while he edits them, until none of the words is left", () => {
      expect(answerInWords(said, "round, not square").spoken).toBe(true);
      expect(answerInWords(said, "").spoken).toBeUndefined();
      expect(answerInWords(typed, "round").spoken).toBeUndefined();
      expect(togglePick(said).spoken).toBe(true);
    });
  });

  it("sends nothing while no card is answered, and treats blank text as unanswered", () => {
    expect(
      buildAnswerMessage(questions, () => ({ pick: false, text: "  ", updatedAt: 1 }), true),
    ).toBeNull();
  });

  it("names a question without a label by its title", () => {
    const message = buildAnswerMessage(
      [question("ship-it", "Ship it", null, null)],
      () => ({
        pick: true,
        text: "",
        updatedAt: 1,
      }),
      true,
    );
    expect(message?.text).toBe("(Ship it) yes");
  });
});

describe("buildCopyAnswersText", () => {
  const answers: Record<string, AgentQuestionAnswer> = {
    Q100: { pick: false, text: "round, like the avatars", updatedAt: 1 },
    Q104: { pick: true, text: "", updatedAt: 1 },
    Q200: { pick: true, text: "", updatedAt: 1 },
  };
  const answerFor = (entry: AgentOpenQuestion) => answers[entry.id];

  it("puts each chat's own lines under its title, in order, and leaves out unanswered chats", () => {
    const other = [question("Q200", "Beta layout", "grid")];
    expect(
      buildCopyAnswersText([
        { title: "Alpha chat", messages: [buildAnswerMessage(questions, answerFor, true)] },
        { title: "Quiet chat", messages: [buildAnswerMessage(other, () => undefined, true)] },
        { title: "Beta chat", messages: [buildAnswerMessage(other, answerFor, true)] },
      ]),
    ).toBe(
      [
        "Alpha chat",
        "Q100 (Strip icons) round, like the avatars",
        'Q104 (Sidebar order) go with the agent\'s pick "newest first"',
        "",
        "Beta chat",
        'Q200 (Beta layout) go with the agent\'s pick "grid"',
      ].join("\n"),
    );
  });

  it("is null while nothing is answered", () => {
    expect(buildCopyAnswersText([{ title: "Alpha chat", messages: [null] }])).toBeNull();
    expect(buildCopyAnswersText([])).toBeNull();
  });
});

describe("taking an answer back", () => {
  const file = { id: "u1", fileName: "order.png", mimeType: "image/png", size: 3, path: "/u1" };
  const picked: AgentQuestionAnswer = { pick: true, text: "", files: [file], updatedAt: 1 };

  it("Change on a pick takes it back: unanswered, nothing sent, files kept", () => {
    const cleared = answerAfterChange(picked);
    expect(cleared).toEqual({ pick: false, text: "", files: [file] });
    const answer = { ...togglePick(picked), updatedAt: 2 };
    expect(isQuestionAnswered(answer)).toBe(false);
    expect(buildAnswerMessage(questions, () => answer, true)).toBeNull();
  });

  it("a lit pick tapped again is taken back; an unlit one is picked", () => {
    expect(isQuestionAnswered({ ...togglePick(picked), updatedAt: 2 })).toBe(false);
    expect(togglePick(undefined).pick).toBe(true);
  });

  it("Change on typed words saves nothing, so the words stay to be edited", () => {
    expect(answerAfterChange({ pick: false, text: "round", updatedAt: 1 })).toBeNull();
    expect(answerAfterChange(undefined)).toBeNull();
  });

  it("a cleared answer is not brought back by the host's older pick, and reaches other devices", () => {
    const cleared = { ...togglePick(picked), updatedAt: 2 };
    // This device cleared after the host saved the pick.
    expect(isQuestionAnswered(resolveAnswer(cleared, picked))).toBe(false);
    // Another device still holds the old pick; the host now has the clear.
    expect(isQuestionAnswered(resolveAnswer(picked, cleared))).toBe(false);
  });
});

it("an answer with a pick and words comes back from the host as both", () => {
  const [asked] = questions;
  const both: AgentQuestionAnswer = { pick: true, text: "bigger on\nthe phone", updatedAt: 3 };
  for (const goWithPick of [true, false]) {
    const kept = toKeptAnswer(asked, both, goWithPick);
    // An app from before sends the words of an answer without a pick.
    expect(buildAnswerMessage([asked], () => kept, goWithPick)?.text).toBe(
      buildAnswerMessage([asked], () => both, goWithPick)?.text,
    );
    expect(kept.pick).toBe(false);
    expect(answerOnCard({ ...asked, answer: kept }, undefined, false)).toEqual(both);
  }
});

describe("resolveAnswer", () => {
  it("keeps the newer of this device's answer and the host's", () => {
    const local = { pick: true, text: "", updatedAt: 5 };
    const remote = { pick: false, text: "from the phone", updatedAt: 9 };
    expect(resolveAnswer(local, remote)).toBe(remote);
    expect(resolveAnswer({ ...local, updatedAt: 10 }, remote)?.pick).toBe(true);
    expect(resolveAnswer(undefined, remote)).toBe(remote);
  });
});
