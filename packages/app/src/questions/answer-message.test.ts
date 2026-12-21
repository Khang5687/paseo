import { describe, expect, it } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import {
  answerAfterChange,
  buildAnswerMessage,
  buildCopyAnswersText,
  isQuestionAnswered,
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
    const message = buildAnswerMessage(questions, (entry) => answers[entry.id]);
    expect(message?.text).toBe(
      [
        "Q100 (Strip icons) round, like the avatars",
        "Q104 (Sidebar order) yes: newest first [files: order.png]",
      ].join("\n"),
    );
    // The skipped card stays open: the message does not name it.
    expect(message?.questionIds).toEqual(["Q100", "Q104"]);
    expect(message?.files.map((file) => file.id)).toEqual(["u1"]);
  });

  it("sends nothing while no card is answered, and treats blank text as unanswered", () => {
    expect(
      buildAnswerMessage(questions, () => ({ pick: false, text: "  ", updatedAt: 1 })),
    ).toBeNull();
  });

  it("names a question without a label by its title", () => {
    const message = buildAnswerMessage([question("ship-it", "Ship it", null, null)], () => ({
      pick: true,
      text: "",
      updatedAt: 1,
    }));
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
        { title: "Alpha chat", messages: [buildAnswerMessage(questions, answerFor)] },
        { title: "Quiet chat", messages: [buildAnswerMessage(other, () => undefined)] },
        { title: "Beta chat", messages: [buildAnswerMessage(other, answerFor)] },
      ]),
    ).toBe(
      [
        "Alpha chat",
        "Q100 (Strip icons) round, like the avatars",
        "Q104 (Sidebar order) yes: newest first",
        "",
        "Beta chat",
        "Q200 (Beta layout) yes: grid",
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
    expect(buildAnswerMessage(questions, () => answer)).toBeNull();
  });

  it("a lit pick tapped again is taken back; an unlit one is picked", () => {
    expect(isQuestionAnswered({ ...togglePick(picked), updatedAt: 2 })).toBe(false);
    expect(togglePick({ pick: false, text: "round", updatedAt: 1 })).toEqual({
      pick: true,
      text: "",
      files: [],
    });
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

describe("resolveAnswer", () => {
  it("keeps the newer of this device's answer and the host's", () => {
    const local = { pick: true, text: "", updatedAt: 5 };
    const remote = { pick: false, text: "from the phone", updatedAt: 9 };
    expect(resolveAnswer(local, remote)).toBe(remote);
    expect(resolveAnswer({ ...local, updatedAt: 10 }, remote)?.pick).toBe(true);
    expect(resolveAnswer(undefined, remote)).toBe(remote);
  });
});
