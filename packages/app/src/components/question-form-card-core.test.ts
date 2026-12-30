import {
  assert as assertProperty,
  boolean,
  constantFrom,
  oneof,
  property,
  string,
  tuple,
  uniqueArray,
} from "fast-check";
import { describe, expect, test } from "vitest";
import {
  NO_ANSWER_YET,
  draftFromQuestionForm,
  questionFormFromDraft,
  areQuestionsAnswered,
  buildQuestionFormAnswerLists,
  buildQuestionFormAnswers,
  isOneTapQuestion,
  parseQuestionFormQuestions,
  questionShowsTextInput,
  resolveDismissLabel,
  shouldSubmitEmptyOnDismiss,
} from "./question-form-card-core";

test("rule: the app sends each option I tick and each answer I type as one answer, commas and all", () => {
  const words = constantFrom("Red", "Red, warm", "a,b", "Đỏ, xanh");
  const option = tuple(words, boolean());
  const options = uniqueArray(option, { selector: ([label]) => label, minLength: 1 });
  assertProperty(
    property(options, oneof(words, string()), boolean(), (choices, typed, multiSelect) => {
      const questions = parseQuestionFormQuestions({
        questions: [
          {
            question: "Which colors?",
            header: "Colors",
            multiSelect,
            allowOther: true,
            options: choices.map(([label]) => ({ label })),
          },
        ],
      });
      if (!questions) throw new Error("questions did not parse");
      const all = choices.flatMap(([, isTicked], index) => (isTicked ? [index] : []));
      // A question with one answer holds one tick, and what I type takes its place.
      const ticked = multiSelect ? all : all.slice(0, 1);
      const typedAnswer = typed.trim() === "" ? [] : [typed.trim()];
      const mine = ticked.map((index) => choices[index][0] as string);
      const answers =
        multiSelect || typedAnswer.length === 0 ? [...mine, ...typedAnswer] : typedAnswer;

      const sent = buildQuestionFormAnswerLists(questions, { 0: new Set(ticked) }, { 0: typed });
      expect(sent.Colors ?? []).toEqual(answers);
    }),
  );
});

describe("question form card core", () => {
  test("treats optional input prompts as skippable empty answers", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Optional comment?",
          header: "Response",
          options: [],
          multiSelect: false,
          placeholder: "Optional comment (press Enter to skip)...",
          allowEmpty: true,
          dismissLabel: "Skip",
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    expect(areQuestionsAnswered(questions, {}, {})).toBe(true);
    expect(buildQuestionFormAnswers(questions, {}, {})).toEqual({
      Response: "",
      "Optional comment?": "",
    });
    expect(shouldSubmitEmptyOnDismiss(questions)).toBe(true);
    expect(resolveDismissLabel(questions)).toBe("Skip");
  });

  test("requires a selection for option-only questions", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Pick one",
          header: "Response",
          options: [{ label: "A" }, { label: "B" }],
          multiSelect: false,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    const [question] = questions;
    if (!question) throw new Error("question missing");
    expect(questionShowsTextInput(question)).toBe(false);
    expect(areQuestionsAnswered(questions, {}, { 0: "freeform" })).toBe(false);
    expect(areQuestionsAnswered(questions, { 0: new Set([1]) }, {})).toBe(true);
    expect(buildQuestionFormAnswers(questions, { 0: new Set([1]) }, {})).toEqual({
      Response: "B",
      "Pick one": "B",
    });
  });

  test("keeps checked options and appends the other answer for multi-select", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Which fruits do you like?",
          header: "Fruits",
          options: [{ label: "Apple" }, { label: "Banana" }, { label: "Cherry" }],
          multiSelect: true,
          allowOther: true,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    expect(buildQuestionFormAnswers(questions, { 0: new Set([0, 2]) }, { 0: " durian " })).toEqual({
      Fruits: "Apple, Cherry, durian",
      "Which fruits do you like?": "Apple, Cherry, durian",
    });
    expect(buildQuestionFormAnswers(questions, { 0: new Set([0, 2]) }, {})).toEqual({
      Fruits: "Apple, Cherry",
      "Which fruits do you like?": "Apple, Cherry",
    });
    expect(buildQuestionFormAnswers(questions, { 0: new Set() }, { 0: "durian" })).toEqual({
      Fruits: "durian",
      "Which fruits do you like?": "durian",
    });
    expect(buildQuestionFormAnswers(questions, {}, { 0: "durian" })).toEqual({
      Fruits: "durian",
      "Which fruits do you like?": "durian",
    });
  });

  test("lists answers per question so commas in labels and custom text survive", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Which colors?",
          header: "Colors",
          options: [{ label: "Red, warm" }, { label: "Blue" }, { label: "Green" }],
          multiSelect: true,
          allowOther: true,
        },
        {
          question: "Which provider?",
          header: "Provider",
          options: [{ label: "Claude Code" }, { label: "Codex" }],
          multiSelect: false,
          allowOther: true,
        },
        { question: "Anything else?", header: "Notes", options: [], allowEmpty: true },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    const selections = { 0: new Set([1, 0]), 1: new Set([1]) };
    const otherTexts = { 0: " teal, or anything cool ", 1: "OpenCode, v2 forms" };
    expect(buildQuestionFormAnswerLists(questions, selections, otherTexts)).toEqual({
      Colors: ["Red, warm", "Blue", "teal, or anything cool"],
      "Which colors?": ["Red, warm", "Blue", "teal, or anything cool"],
      Provider: ["OpenCode, v2 forms"],
      "Which provider?": ["OpenCode, v2 forms"],
      Notes: [],
      "Anything else?": [],
    });
    expect(buildQuestionFormAnswers(questions, selections, otherTexts)).toEqual({
      Colors: "Red, warm, Blue, teal, or anything cool",
      "Which colors?": "Red, warm, Blue, teal, or anything cool",
      Provider: "OpenCode, v2 forms",
      "Which provider?": "OpenCode, v2 forms",
      Notes: "",
      "Anything else?": "",
    });
  });

  test("replaces the selected option with the other answer for single-select", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Which provider?",
          header: "Provider",
          options: [{ label: "Claude Code" }, { label: "Codex" }],
          multiSelect: false,
          allowOther: true,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    expect(buildQuestionFormAnswers(questions, { 0: new Set([1]) }, { 0: "OpenCode" })).toEqual({
      Provider: "OpenCode",
      "Which provider?": "OpenCode",
    });
    expect(buildQuestionFormAnswers(questions, { 0: new Set([1]) }, {})).toEqual({
      Provider: "Codex",
      "Which provider?": "Codex",
    });
  });

  test("shows text input for explicit other questions", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Pick or type",
          header: "Response",
          options: [{ label: "A" }],
          isOther: true,
          multiSelect: false,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    const [question] = questions;
    if (!question) throw new Error("question missing");
    expect(questionShowsTextInput(question)).toBe(true);
    expect(areQuestionsAnswered(questions, {}, { 0: "custom" })).toBe(true);
    expect(buildQuestionFormAnswers(questions, {}, { 0: "custom" })).toEqual({
      Response: "custom",
      "Pick or type": "custom",
    });
  });

  test("shows text input for questions that allow other answers", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Pick or type",
          header: "Response",
          options: [{ label: "A" }],
          allowOther: true,
          multiSelect: false,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    const [question] = questions;
    if (!question) throw new Error("question missing");
    expect(questionShowsTextInput(question)).toBe(true);
    expect(areQuestionsAnswered(questions, {}, { 0: "custom" })).toBe(true);
    expect(buildQuestionFormAnswers(questions, {}, { 0: "custom" })).toEqual({
      Response: "custom",
      "Pick or type": "custom",
    });
  });

  test("answers with one tap only a lone single-choice question with bare options", () => {
    const base = {
      question: "Dangerous command",
      header: "Answer",
      options: [{ label: "Allow once" }, { label: "Deny" }],
      multiSelect: false,
    };
    const oneTap = (questions: Record<string, unknown>[]) => {
      const parsed = parseQuestionFormQuestions({ questions });
      if (!parsed) throw new Error("questions did not parse");
      return isOneTapQuestion(parsed);
    };

    expect(oneTap([base])).toBe(true);
    expect(oneTap([{ ...base, multiSelect: true }])).toBe(false);
    expect(oneTap([{ ...base, allowOther: true }])).toBe(false);
    expect(oneTap([{ ...base, options: [] }])).toBe(false);
    expect(oneTap([{ ...base, options: [{ label: "A", description: "detail" }] }])).toBe(false);
    expect(oneTap([{ ...base, options: [{ label: "A", description: " \n" }] }])).toBe(true);
    expect(oneTap([{ ...base, options: [{ label: "A", preview: "<Tabs />" }] }])).toBe(false);
    expect(oneTap([base, { ...base, header: "Second" }])).toBe(false);
  });

  test("keeps option previews so options can be compared", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Which layout?",
          header: "Layout",
          options: [
            {
              label: "Tabs",
              description: "One tab per section",
              preview: "<Tabs>\n  <Tab />\n</Tabs>",
            },
            { label: "Single page" },
          ],
          multiSelect: false,
        },
      ],
    });

    expect(questions?.[0]?.options).toEqual([
      { label: "Tabs", description: "One tab per section", preview: "<Tabs>\n  <Tab />\n</Tabs>" },
      { label: "Single page", description: undefined, preview: undefined },
    ]);
  });

  test("Send what I have answers the open questions with 'No answer yet' and files with paths", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Storage?",
          header: "Storage",
          options: [{ label: "SQLite" }],
          multiSelect: false,
        },
        { question: "Port?", header: "Port", options: [{ label: "6767" }], multiSelect: false },
        { question: "Logo?", header: "Logo", options: [{ label: "Keep" }], multiSelect: false },
      ],
    });
    if (!questions) throw new Error("questions did not parse");
    const file = {
      id: "f1",
      fileName: "logo.png",
      mimeType: "image/png",
      size: 3,
      path: "/up/logo.png",
    };

    expect(
      buildQuestionFormAnswers(
        questions,
        { 0: new Set([0]) },
        {},
        {
          files: { 2: [file] },
          fillUnanswered: NO_ANSWER_YET,
        },
      ),
    ).toEqual({
      Storage: "SQLite",
      "Storage?": "SQLite",
      Port: NO_ANSWER_YET,
      "Port?": NO_ANSWER_YET,
      Logo: "Files: /up/logo.png",
      "Logo?": "Files: /up/logo.png",
    });
  });

  test("a box's state survives the trip through a draft", () => {
    const file = {
      id: "f1",
      fileName: "a.txt",
      mimeType: "text/plain",
      size: 1,
      path: "/up/a.txt",
    };
    const draft = draftFromQuestionForm({
      selections: { 0: new Set([2, 0]) },
      otherTexts: { 1: "Postgres" },
      files: { 1: [file] },
      updatedAt: 5,
    });
    expect(draft.answers["0"]?.selected).toEqual([0, 2]);
    expect(questionFormFromDraft(draft)).toEqual({
      selections: { 0: new Set([0, 2]) },
      otherTexts: { 1: "Postgres" },
      files: { 1: [file] },
    });
  });

  test("keeps each answer when questions share a header", () => {
    const questions = parseQuestionFormQuestions({
      questions: [
        {
          question: "Did the check pass?",
          header: "Check",
          options: [{ label: "Passed" }, { label: "Something failed" }],
          multiSelect: false,
        },
        {
          question: "Roll it out?",
          header: "Check",
          options: [{ label: "Yes" }, { label: "Not yet" }],
          multiSelect: false,
        },
      ],
    });

    if (!questions) throw new Error("questions did not parse");
    const answers = buildQuestionFormAnswers(questions, { 0: new Set([0]), 1: new Set([1]) }, {});
    expect(answers["Did the check pass?"]).toBe("Passed");
    expect(answers["Roll it out?"]).toBe("Not yet");
  });
});
