import React, { act, useCallback } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  commands,
  constant,
  constantFrom,
  lorem,
  modelRun,
  oneof,
  property,
  record,
  tuple,
  type Command,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentOpenQuestion,
  AgentQuestionAnswer,
  AgentQuestionAnswerFile,
} from "@getpaseo/protocol/messages";
import { i18n as testI18n, loadLocale } from "@/i18n/i18next";
import { LANGUAGE_OPTIONS, type SupportedLocale } from "@/i18n/locales";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { spoken } from "@/test-utils/spoken-dictation";
import { buildAnswerMessage } from "./answer-message";
import { useQuestionAnswerStore } from "./answer-store";
import { showMessageBox } from "./message-box";
import { QuestionCard, useOpenQuestionAnswers } from "./question-card";

// Load translations so the buttons carry their real names.
void testI18n;

const serverId = "card-host";
const agentId = "card-agent";

// The Markdown engine does not load in this harness; what goes through it is marked.
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <div data-markdown>{text}</div>,
}));

// The paperclip pulls in the composer's upload stack, which does not load here either. A tap
// starts an upload; it hands its file to the card it was tapped on when it ends.
type HandOver = (files: AgentQuestionAnswerFile[]) => void;
const uploads: HandOver[] = [];
function StartUpload({ onAdd }: { onAdd: HandOver }) {
  const start = useCallback(() => uploads.push(onAdd), [onAdd]);
  return <button type="button" data-testid="attach" onClick={start} />;
}
vi.mock("@/questions/answer-files", () => ({
  AttachFilesButton: StartUpload,
  AnswerFileList: ({ files }: { files: readonly AgentQuestionAnswerFile[] }) => (
    <div data-testid="files">{files.map((file) => file.fileName).join("|")}</div>
  ),
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => null,
    getSnapshot: () => null,
    subscribeAll: () => () => {},
  }),
  useHostRuntimeClient: () => null,
  useHosts: () => [],
}));

// A card only shows and saves answers. What sends them loads the whole composer.
vi.mock("@/questions/send-answers", () => ({ sendQuestionAnswers: vi.fn() }));
vi.mock("@/questions/message-box", () => ({ showMessageBox: vi.fn() }));
vi.mock("@/composer/input/state", () => ({ resolveSendNowBehavior: vi.fn() }));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => toast }));
// Opening a chat loads the whole workspace, and no test here does it.
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));
vi.mock("@/hooks/use-settings", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAppSettings: () => ({ settings: { muteAudioWhileDictating: false } }),
}));
vi.mock("@/usage-store/taps", () => ({ recordTap: vi.fn() }));

// A mic and a speech engine the test drives, under the real dictation store.
vi.mock("@/dictation/app-store", async () => ({
  dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
}));
const voiceMode = vi.hoisted(() => ({ on: false }));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceRuntimeOptional: () => ({ getSnapshot: () => ({ isVoiceMode: voiceMode.on }) }),
}));

const PHONE_WIDTH = { width: 340 };

function Cards() {
  const { questions, answers } = useOpenQuestionAnswers(serverId, agentId);
  return (
    <div style={PHONE_WIDTH}>
      {questions.map((question) => (
        <QuestionCard
          key={question.id}
          serverId={serverId}
          agentId={agentId}
          question={question}
          answer={answers.get(question.id)}
        />
      ))}
    </div>
  );
}

/** The words Send would take now. It stays on the screen when the cards leave. */
function SendLine() {
  const { questions, answers } = useOpenQuestionAnswers(serverId, agentId);
  const message = buildAnswerMessage(questions, (question) => answers.get(question.id), true);
  return <div data-testid="send">{message?.text ?? ""}</div>;
}

let root: Root;
let container: HTMLDivElement;

/** One card for the question, as if just opened. */
function open(question: Partial<AgentOpenQuestion> = {}) {
  uploads.length = 0;
  const asked: AgentOpenQuestion = {
    id: "Q1",
    label: "Q1",
    title: "Theme",
    body: "Which one?",
    pick: "dark blue",
    askedAt: "2026-12-20T00:00:00Z",
    ...question,
  };
  const agent = { id: agentId, serverId, openQuestions: [asked] } as unknown as Agent;
  act(() => root.render(null));
  act(() => {
    useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
    useDraftStore.setState({ drafts: {} });
    useSessionStore.getState().initializeSession(serverId, null);
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
    root.render(<Cards />);
  });
}

const find = (testID: string) => container.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
const field = (id = "Q1") =>
  find(`open-question-${id}-text`) as HTMLInputElement | HTMLTextAreaElement | null;

function tap(testID: string) {
  const button = find(testID);
  if (!button) throw new Error(`${testID} is not on the card`);
  act(() => button.click());
}

function type(text: string, id?: string) {
  const input = field(id);
  if (!input) throw new Error("the card shows no field");
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, text);
    input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
  });
}

function pressEnter() {
  act(() => {
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

const photo = (fileName: string): AgentQuestionAnswerFile => ({
  id: fileName,
  fileName,
  mimeType: "image/png",
  size: 1,
  path: `/${fileName}`,
});

function finishUpload(fileName: string) {
  act(() => uploads.shift()?.([photo(fileName)]));
}

/** The answer Send would take from this device's store. */
const saved = () => Object.values(useQuestionAnswerStore.getState().answers)[0]?.Q1;

const words = oneof(
  constantFrom("round, like the avatars", "Đổi màu nhé", "🙂", "Q2 no", "x".repeat(200)),
  lorem({ maxCount: 30 }),
);

beforeEach(() => {
  // App sources compile against the classic JSX runtime, which expects React on the global.
  vi.stubGlobal("React", React);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("rule: with several questions open, no two buttons or fields sound the same", () => {
  assertProperty(
    property(
      array(constantFrom("answered", "typed", "open"), { minLength: 2, maxLength: 5 }),
      (states) => {
        open();
        const questions = states.map((_, index) => ({
          id: `Q${index + 1}`,
          label: `Q${index + 1}`,
          // The titles may be the same; the number is not.
          title: "Theme",
          body: "Which one?",
          pick: "dark blue",
          askedAt: "2026-12-20T00:00:00Z",
        }));
        const agent = { id: agentId, serverId, openQuestions: questions } as unknown as Agent;
        act(() => useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]])));
        states.forEach((state, index) => {
          if (state === "answered") tap(`open-question-Q${index + 1}-pick`);
          if (state === "typed") type("round, like the avatars", `Q${index + 1}`);
        });
        // The paperclip is a stand-in here, with no name of its own.
        const names = [...container.querySelectorAll("button, [role=button], textarea, input")]
          .filter((element) => element.getAttribute("data-testid") !== "attach")
          .map((element) => element.getAttribute("aria-label") ?? element.textContent);
        expect(names.length).toBeGreaterThanOrEqual(states.length);
        expect(new Set(names).size).toBe(names.length);
      },
    ),
    { numRuns: 20 },
  );
});

describe("a question card that leaves the screen", () => {
  it("leaves half-typed words out of Send", () => {
    open();
    act(() =>
      root.render(
        <>
          <SendLine />
          <Cards />
        </>,
      ),
    );
    type("round, like the avatars");
    expect(find("send")?.textContent).toContain("round, like the avatars");
    act(() => root.render(<SendLine />));
    expect(field()).toBeNull();
    expect(find("send")?.textContent).toBe("");
    expect(saved()?.text).toBe("round, like the avatars");
  });
});

describe("the agent's pick with his own words", () => {
  const PICK_AND_WORDS =
    'Q1 (Theme) go with the agent\'s pick "dark blue", and in my own words: bigger on the phone';
  const openWithSend = () => {
    open();
    act(() =>
      root.render(
        <>
          <SendLine />
          <Cards />
        </>,
      ),
    );
  };

  it("Add words keeps the pick, takes the cursor to the words, and folds to both", () => {
    openWithSend();
    tap("open-question-Q1-pick");
    tap("open-question-Q1-add-words");
    expect(document.activeElement).toBe(field());
    type("bigger on the phone");
    expect(find("send")?.textContent).toBe(PICK_AND_WORDS);
    pressEnter();
    const folded = find("open-question-Q1-answered")?.textContent;
    expect(folded).toContain("Agent's pick: dark blue");
    expect(folded).toContain("You added: bigger on the phone");
    expect(find("send")?.textContent).toBe(PICK_AND_WORDS);
  });

  it("the pick taken after the words keeps them", () => {
    openWithSend();
    type("bigger on the phone");
    tap("open-question-Q1-pick");
    expect(find("send")?.textContent).toBe(PICK_AND_WORDS);
  });

  it("Enter with nothing added folds the card with the pick alone", () => {
    openWithSend();
    tap("open-question-Q1-pick");
    tap("open-question-Q1-add-words");
    pressEnter();
    expect(find("open-question-Q1-answered")).not.toBeNull();
    expect(find("send")?.textContent).toBe('Q1 (Theme) go with the agent\'s pick "dark blue"');
  });

  it("Change leaves only his words, and there is no Add words without a pick", () => {
    openWithSend();
    type("bigger on the phone");
    tap("open-question-Q1-pick");
    tap("open-question-Q1-change");
    expect(field()?.value).toBe("bigger on the phone");
    expect(find("send")?.textContent).toBe("Q1 (Theme) bigger on the phone");
    pressEnter();
    expect(find("open-question-Q1-add-words")).toBeNull();
  });
});

describe("an answer that stands in the message box", () => {
  const write = (text: string) =>
    act(() =>
      useDraftStore
        .getState()
        .replaceDraftText({ draftKey: buildDraftStoreKey({ serverId, agentId }), text }),
    );

  it("makes the card one line with a way there, until he deletes it there", () => {
    open();
    type("round");
    write("Q1 (Theme) round\n\nand make it fast");
    expect(find("open-question-Q1-in-box")?.textContent).toContain("Theme · In your message box");
    expect(field()).toBeNull();
    tap("open-question-Q1-show-box");
    expect(showMessageBox).toHaveBeenCalledWith(serverId, agentId);
    write("and make it fast");
    expect(field()?.value).toBe("round");
  });
});

describe("speaking an answer", () => {
  const spokenKey = `question:${serverId}:${agentId}:Q1`;
  const named = (name: string) => {
    const button = container.querySelector<HTMLElement>(`[aria-label="${name}"]`);
    if (!button) throw new Error(`${name} is not on the card`);
    return button;
  };

  async function startTalking() {
    tap("open-question-Q1-text-mic");
    await act(() => spoken.whenStatus(spokenKey, "recording"));
    act(() => spoken.talk());
  }

  async function stopTalking(heard: string | null) {
    spoken.hear(heard);
    act(() => named("Insert transcription").click());
    await act(() => spoken.whenStatus(spokenKey, heard === null ? "failed" : "idle"));
  }

  afterEach(async () => {
    voiceMode.on = false;
    toast.error.mockClear();
    await act(() => spoken.reset());
  });

  it("puts the words behind the typed ones, as words he can still change, and Send takes them", async () => {
    open();
    act(() =>
      root.render(
        <>
          <SendLine />
          <Cards />
        </>,
      ),
    );
    type("round,");
    await startTalking();
    // The recording stands in the field's place, and only puts words in: nothing here sends.
    expect(field()).toBeNull();
    expect(container.querySelector('[aria-label="Insert transcription and send"]')).toBeNull();
    await stopTalking("like the avatars");
    expect(field()?.value).toBe("round, like the avatars");
    expect(find("open-question-Q1-answered")).toBeNull();
    expect(find("send")?.textContent).toBe("Q1 (Theme) round, like the avatars");
    expect(saved()?.spoken).toBe(true);
    type("round");
    expect(saved()).toMatchObject({ text: "round", spoken: true });
    pressEnter();
    expect(find("open-question-Q1-answered")).not.toBeNull();
    expect(saved()?.spoken).toBe(true);
  });

  it("leaves the field as it was when he throws the recording away", async () => {
    open();
    type("round,");
    await startTalking();
    act(() => named("Cancel dictation").click());
    await act(() => spoken.whenStatus(spokenKey, "idle"));
    expect(field()?.value).toBe("round,");
    expect(saved()?.spoken).toBeUndefined();
  });

  it("keeps the card open under a recording when the pick is taken, and adds the words to it", async () => {
    open();
    await startTalking();
    tap("open-question-Q1-pick");
    expect(find("open-question-Q1-answered")).toBeNull();
    await stopTalking("but light");
    expect(field()?.value).toBe("but light");
    expect(saved()?.pick).toBe(true);
  });

  it("still has a failed recording when the card comes back, and Retry gives the words", async () => {
    open();
    await startTalking();
    await stopTalking(null);
    act(() => root.render(null));
    act(() => root.render(<Cards />));
    expect(field()).toBeNull();
    spoken.hear("light");
    act(() => named("Retry dictation").click());
    await act(() => spoken.whenStatus(spokenKey, "idle"));
    expect(field()?.value).toBe("light");
  });

  it("starts nothing while Voice mode is on, and says why", () => {
    voiceMode.on = true;
    open();
    tap("open-question-Q1-text-mic");
    expect(toast.error).toHaveBeenCalledWith("Turn Voice mode off first, then speak your answer.");
    expect(spoken.status(spokenKey)).toBe("idle");
  });
});

describe("a question card during an upload", () => {
  it("keeps the words typed while a photo uploads", () => {
    open();
    tap("attach");
    type("round, like the avatars");
    finishUpload("a.png");
    expect(saved()).toMatchObject({ text: "round, like the avatars", pick: false });
    expect(field()?.value).toBe("round, like the avatars");
    expect(find("files")?.textContent).toBe("a.png");
  });

  it("keeps the words typed over an older answer from the host while a photo uploads", () => {
    open({ answer: { pick: false, text: "square", draft: true, updatedAt: 1 } });
    tap("attach");
    type("round, like the avatars");
    finishUpload("a.png");
    expect(field()?.value).toBe("round, like the avatars");
    expect(find("files")?.textContent).toBe("a.png");
  });

  it("keeps both photos when two upload at once", () => {
    open();
    tap("attach");
    tap("attach");
    finishUpload("a.png");
    finishUpload("b.png");
    expect(find("files")?.textContent).toBe("a.png|b.png");
  });

  it("rule: whatever he does while files upload, his words, his pick and every file stay", () => {
    interface Model {
      /** An older answer the host keeps, given on another device. */
      onHost: AgentQuestionAnswer | undefined;
      pick: boolean;
      text: string;
      folded: boolean;
      files: string[];
      uploading: number;
    }
    class Step implements Command<Model, null> {
      constructor(
        readonly kind: "type" | "enter" | "pick" | "add" | "change" | "attach" | "uploaded",
        readonly text: string,
      ) {}
      check(model: Model) {
        if (this.kind === "uploaded") return model.uploading > 0;
        if (this.kind === "enter") return !model.folded && (model.pick || model.text !== "");
        if (this.kind === "add") return model.folded && model.pick;
        return this.kind === "change" ? model.folded : !model.folded;
      }
      run(model: Model) {
        if (this.kind === "type") {
          type(this.text);
          model.text = this.text;
        } else if (this.kind === "enter") {
          pressEnter();
          model.folded = true;
        } else if (this.kind === "pick") {
          tap("open-question-Q1-pick");
          Object.assign(model, { pick: !model.pick, folded: !model.pick });
        } else if (this.kind === "add") {
          tap("open-question-Q1-add-words");
          model.folded = false;
        } else if (this.kind === "change") {
          tap("open-question-Q1-change");
          Object.assign(model, { pick: false, folded: false });
        } else if (this.kind === "attach") {
          tap("attach");
          model.uploading += 1;
        } else {
          const fileName = `${model.files.length}.png`;
          finishUpload(fileName);
          model.files.push(fileName);
          model.uploading -= 1;
        }
        const answer = saved() ?? model.onHost;
        expect(answer?.pick ?? false).toBe(model.pick);
        expect(answer?.text ?? "").toBe(model.text);
        expect((answer?.files ?? []).map((file) => file.fileName)).toEqual(model.files);
        expect(find("open-question-Q1-answered") !== null).toBe(model.folded);
        if (!model.folded) {
          expect(field()?.value).toBe(model.text);
          expect(find("files")?.textContent).toBe(model.files.join("|"));
        }
      }
      toString() {
        return this.kind === "type" ? `type ${JSON.stringify(this.text)}` : this.kind;
      }
    }
    const step = tuple(
      constantFrom(
        ...(["type", "enter", "pick", "add", "change"] as const),
        ...(["attach", "attach", "uploaded", "uploaded", "uploaded"] as const),
      ),
      words,
    ).map(([kind, text]) => new Step(kind, text));
    const files = constantFrom<AgentQuestionAnswerFile[]>([], [photo("host.png")]);
    const updatedAt = constant(1);
    const onHost = oneof(
      constant(undefined),
      record({ pick: constant(true), text: constant(""), files, updatedAt }),
      record({ pick: constant(false), text: words, files, updatedAt }),
      record({ pick: constant(false), text: words, files, updatedAt, draft: constant(true) }),
    );
    const newCard = (answer: AgentQuestionAnswer | undefined) => () => {
      open({ answer });
      const model: Model = {
        onHost: answer,
        pick: answer?.pick ?? false,
        text: answer?.text ?? "",
        folded: answer !== undefined && !answer.draft,
        files: (answer?.files ?? []).map((file) => file.fileName),
        uploading: 0,
      };
      return { model, real: null };
    };
    assertProperty(
      property(onHost, commands([step], { maxCommands: 15 }), (answer, steps) =>
        modelRun(newCard(answer), steps),
      ),
      { numRuns: 50 },
    );
  });
});

describe("the field for his own words", () => {
  it("rule: he can read back everything he typed, up to five lines at once", () => {
    open();
    const answer = array(words, { minLength: 1, maxLength: 4 }).map((lines) => lines.join("\n"));
    assertProperty(
      property(answer, (text) => {
        type(text);
        const input = field();
        if (!input) throw new Error("the card shows no field");
        expect(input.value).toBe(text);
        // Nothing runs out at the side.
        expect(input.scrollWidth).toBeLessThanOrEqual(input.clientWidth);
        const fiveLines = parseFloat(getComputedStyle(input).lineHeight) * 5;
        expect(input.clientHeight + 1).toBeGreaterThanOrEqual(
          Math.min(input.scrollHeight, fiveLines),
        );
      }),
      { numRuns: 25 },
    );
  });
});

describe("whose words a pick is", () => {
  const LOCALES = LANGUAGE_OPTIONS.flatMap(({ value }) => (value === "system" ? [] : value));
  async function readsIn(locale: SupportedLocale) {
    await act(async () => void (await testI18n.changeLanguage(locale)));
  }
  function sendLine() {
    act(() => root.render(<SendLine />));
    return find("send")?.textContent;
  }
  afterEach(() => readsIn("en"));

  it("rule: the pick stands as the agent's own on the card, once, in every language", async () => {
    await Promise.all(LOCALES.map(loadLocale));
    const pick = constantFrom("I put it on the Omen", "Yes: A, one key", "Yes, start now", "no");
    await assertProperty(
      asyncProperty(constantFrom(...LOCALES), pick, async (locale, said) => {
        await readsIn(locale);
        const mine = testI18n.t("questions.myPick");
        open({ pick: said });
        const text = container.textContent ?? "";
        expect(text).toContain(`➡️ **${mine}** ${said}`);
        expect(text.split(mine)).toHaveLength(2);

        // Once he took it, "my" would be his.
        tap("open-question-Q1-pick");
        const folded = find("open-question-Q1-answered")?.textContent ?? "";
        expect(folded).toContain(`· ${testI18n.t("questions.agentPick", { pick: said })}`);
        expect(folded).not.toContain(mine);
        // The agent reads English, whatever language he reads.
        expect(sendLine()).toBe(`Q1 (Theme) go with the agent's pick "${said}"`);
      }),
      { numRuns: 40 },
    );
  });
});

describe("Markdown on a question card", () => {
  it("shows a title and a picked answer as words, without their marks", () => {
    open({ title: "Keep `main`?", pick: "**yes**, keep [it](https://paseo.sh)" });
    expect(container.textContent).toContain("Q1 · Keep main?");
    tap("open-question-Q1-pick");
    expect(find("open-question-Q1-answered")?.textContent).toContain("yes, keep it");
  });

  it("rule: he never sees raw Markdown marks on a card, open or folded", () => {
    const word = constantFrom("icons", "dark-blue", "Đổi màu", "🙂", "fork_main", "365");
    const marked = tuple(
      word,
      constantFrom<(text: string) => string>(
        (text) => text,
        (text) => `**${text}**`,
        (text) => `*${text}*`,
        (text) => `\`${text}\``,
        (text) => `~~${text}~~`,
        (text) => `[${text}](https://paseo.sh/a)`,
      ),
    ).map(([text, mark]) => ({ text, source: mark(text) }));
    const phrase = array(marked, { minLength: 1, maxLength: 5 });
    const source = (parts: { source: string }[]) => parts.map((part) => part.source).join(" ");
    const plain = (parts: { text: string }[]) => parts.map((part) => part.text).join(" ");
    /** What the card shows as plain text; the Markdown renderer draws the rest. */
    const plainText = () => {
      const copy = container.cloneNode(true) as HTMLElement;
      for (const element of copy.querySelectorAll("[data-markdown]")) element.remove();
      return copy.textContent ?? "";
    };
    const marks = /[*`~[\]]|\(http/;
    assertProperty(
      property(phrase, phrase, phrase, (title, body, pick) => {
        open({ title: source(title), body: source(body), pick: source(pick) });
        expect(plainText()).toContain(plain(title));
        expect(plainText()).not.toMatch(marks);
        expect(container.textContent).toContain(source(body));
        tap("open-question-Q1-pick");
        expect(plainText()).toContain(`${plain(title)} · Agent's pick: ${plain(pick)}`);
        expect(plainText()).not.toMatch(marks);
      }),
      { numRuns: 25 },
    );
  });
});
