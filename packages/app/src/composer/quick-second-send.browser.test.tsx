import AsyncStorage from "@react-native-async-storage/async-storage";
import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act } from "react";
import { makeMutable } from "react-native-reanimated";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { AttachmentMetadata, UserComposerAttachment } from "@/attachments/types";
import { installComposerTextReader } from "../../e2e/support/composer-text.mjs";
import { CommandCenterProvider } from "@/command-center/provider";
import { Composer } from "@/composer";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { useOutboxStore } from "@/composer/outbox/store";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { keepDraftOnDevice, useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import { makeChat, workFields } from "@/test/chat-family";
import { createConnectedHostClient, createHostConnection } from "@/test/connected-host";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedSessionHostClient } from "@/test/seed-session";

const HOST = "omen";
const CHAT = "chat-1";
const FEATURES = {
  inlineAttachmentRefs: true,
  uploadedImageAttachments: true,
  agentMessageQueue: true,
  runResultChips: true,
  runResultAdd: true,
};
const FINISHED_RUN = { id: "run-1", label: "C1", exitCode: 0, lines: ["hello"], at: "2026-12-27" };

const NO_KEYBOARD = {
  shift: makeMutable(0),
  layoutShift: makeMutable(0),
  isMoving: makeMutable(false),
  bottomInset: makeMutable(0),
};

interface HeldSend {
  text: string;
  behavior: string | undefined;
  accept: () => void;
  refuse: (error: string) => void;
}

/** What reached the host, in order. The host answers when the test says so. */
let sends: HeldSend[] = [];
let commands: string[] = [];
const connection = createHostConnection();
let draft!: ReturnType<typeof useAgentInputDraft>;

beforeAll(async () => {
  installComposerTextReader();
  await seedSessionHostClient(
    HOST,
    createConnectedHostClient({
      serverId: HOST,
      features: FEATURES,
      connection,
      answers: {
        sendAgentMessage: (_agentId, text, options) =>
          new Promise((resolve, reject) => {
            sends.push({
              text,
              behavior: options?.activeTurnBehavior,
              accept: () => resolve({} as never),
              refuse: (error) => reject(new Error(error)),
            });
          }),
        cancelAgent: async () => {},
      },
    }),
  );
  useSessionStore.getState().updateSessionServerInfo(HOST, {
    serverId: HOST,
    hostname: "omen",
    version: "0.23.0",
    features: FEATURES,
  });
});
afterAll(unmountFromApp);

const DRAFT_KEY = `agent:${HOST}:${CHAT}`;
/** What the host does with the first message of a new chat, when the box is one of a new chat. */
let makeNewChat: (() => Promise<void>) | null = null;
const keepDraft = () => keepDraftOnDevice(DRAFT_KEY);

function Chat() {
  draft = useAgentInputDraft({ draftKey: DRAFT_KEY });
  return (
    <Composer
      agentId={CHAT}
      serverId={HOST}
      isPaneFocused
      textSource={draft.textSource}
      onChangeText={draft.editText}
      onReplaceText={draft.replaceText}
      onReturnDraft={draft.returnDraft}
      onKeepDraft={makeNewChat ? keepDraft : undefined}
      onSubmitMessage={makeNewChat ?? undefined}
      textReplacement={draft.textReplacement}
      attachments={draft.attachments}
      onChangeAttachments={draft.setAttachments}
      cwd="/repo"
      getDraftRevision={draft.getRevision}
      clearDraft={draft.clear}
      onClientSlashCommand={runCommand}
    />
  );
}

async function runCommand(command: { name: string }) {
  commands.push(command.name);
}

async function openChat({
  isWorking = false,
  isPhone = false,
  hasRun = false,
} = {}): Promise<void> {
  const chat = makeChat({
    id: CHAT,
    serverId: HOST,
    ...workFields({ working: isWorking, jobs: 0, jobsReportedAs: "summary" }),
  });
  const runResults = hasRun ? [FINISHED_RUN] : undefined;
  useSessionStore.getState().setAgents(HOST, () => new Map([[CHAT, { ...chat, runResults }]]));
  await mountInApp(
    <CommandCenterProvider>
      <KeyboardShiftContext.Provider value={NO_KEYBOARD}>
        <Chat />
      </KeyboardShiftContext.Provider>
    </CommandCenterProvider>,
    { keyboard: isPhone ? "none" : "attached" },
  );
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  sends = [];
  commands = [];
  makeNewChat = null;
  connection.reconnect();
  useOutboxStore.setState({ entries: {}, waiting: {}, unanswered: {} });
  useDraftStore.setState({ drafts: {}, textReplacementRequestByDraftKey: {} });
  const sessions = useSessionStore.getState();
  sessions.setAgentStreamTail?.(HOST, new Map());
});

// A message left on its way would hold up the next test's.
afterEach(async () => {
  let answered = 0;
  while (answered < sends.length) {
    for (; answered < sends.length; answered += 1) sends[answered]!.accept();
    await settle();
  }
});

const input = () => document.querySelector<HTMLElement>("[data-prompt-editor]")!;
/** What the box shows; the draft must hold the same. */
const shown = () => {
  const text = window.__readComposerText?.(input()) ?? null;
  return text === draft.textSource.getSnapshot() ? text : `not the draft: ${text}`;
};
const errorText = () => find("composer-error")?.textContent ?? null;
const noteText = () => find("composer-send-progress")?.textContent ?? null;
const listed = () =>
  Object.values(useOutboxStore.getState().entries).map(({ text, failure }) => [text, failure]);

async function type(text: string): Promise<void> {
  await expect.poll(input).not.toBeNull();
  input().focus();
  await userEvent.keyboard(text.replaceAll("{", "{{").replaceAll("[", "[["));
  await expect.poll(shown).toContain(text);
}

async function enter(text: string): Promise<void> {
  await type(text);
  await userEvent.keyboard("{Enter}");
}

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
const reached = () => sends.map((send) => send.text);
const waitForSends = (count: number) => expect.poll(() => sends.length).toBe(count);

/** Sends and answers as told, then answers the rest: all he typed must have arrived in order. */
async function typeAndAnswer(steps: string[]): Promise<void> {
  sends = [];
  await openChat();
  const typed: string[] = [];
  for (const step of ["send", ...steps]) {
    if (step === "send") {
      typed.push(`message ${typed.length}`);
      await enter(typed.at(-1)!);
      await expect.poll(shown).toBe("");
    } else {
      sends.at(-1)?.accept();
      await settle();
    }
  }
  for (let index = 0; index < typed.length; index += 1) {
    await expect.poll(() => sends.length).toBeGreaterThan(index);
    sends[index]!.accept();
  }
  await settle();
  expect(reached()).toEqual(typed);
  expect(listed()).toEqual([]);
}

describe("a second message while the first is on its way", () => {
  it("rule: the box takes each at once, and they arrive in order, each once", async () => {
    await assertProperty(
      asyncProperty(
        array(constantFrom("send", "answer"), { minLength: 2, maxLength: 7 }),
        typeAndAnswer,
      ),
      { numRuns: 8 },
    );
  }, 90_000);

  it("both come back above his words, with his caret where it was", async () => {
    await openChat();
    await enter("first");
    await enter("second");
    await type("third one");
    await userEvent.keyboard("{ArrowLeft>4/}");
    await waitForSends(1);
    sends[0]!.refuse("The disk is full");

    await expect.poll(() => shown()).toBe("first\n\nsecond\n\nthird one");
    expect(errorText()).toBe("The disk is full");
    await userEvent.keyboard("!");
    await expect.poll(shown).toBe("first\n\nsecond\n\nthird! one");
    expect(reached()).toEqual(["first"]);

    find("composer-retry-send")!.click();
    await waitForSends(2);
    expect(reached()[1]).toBe("first\n\nsecond\n\nthird! one");
  });

  it("a letter pressed as they come back stays his own", async () => {
    await openChat();
    await enter("first");
    await enter("second");
    await waitForSends(1);
    await act(async () => sends[0]!.refuse("The disk is full"));
    await expect.poll(() => shown()).toBe("first\n\nsecond");
    await userEvent.keyboard("n");
    await expect.poll(shown).toBe("first\n\nsecond\n\nn");
  });

  it("the pictures and files of both come back once each, under their own numbers", async () => {
    await openChat();
    const picture = (id: string): AttachmentMetadata => ({
      id,
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: id,
      createdAt: 1,
      fileName: `${id}.png`,
      byteSize: 3,
    });
    const attach = async (attachments: UserComposerAttachment[]) => {
      act(() => draft.setAttachments(attachments));
      await settle();
    };
    await attach([{ kind: "image", metadata: picture("cat") }]);
    await enter("look [Image #1]");
    const file = {
      type: "uploaded_file" as const,
      id: "plan",
      fileName: "plan.md",
      mimeType: "text/markdown",
      size: 3,
      path: "/plan.md",
    };
    await attach([
      { kind: "image", metadata: picture("dog") },
      { kind: "file", attachment: file },
    ]);
    await enter("and [Image #1]");
    await waitForSends(1);
    sends[0]!.refuse("The disk is full");

    await expect.poll(() => shown()).toBe("look [Image #1]\n\nand [Image #2]");
    expect(
      draft.attachments.map((attachment) => {
        if (attachment.kind === "image") return attachment.metadata.id;
        return attachment.kind === "file" ? attachment.attachment.id : attachment.kind;
      }),
    ).toEqual(["cat", "dog", "plan"]);
  });

  it("a command is never joined to other words", async () => {
    await openChat();
    await enter("first");
    await enter("/compact");
    await enter("after it");
    await waitForSends(1);
    sends[0]!.refuse("The disk is full");

    await expect.poll(() => shown()).toBe("first");
    expect(errorText()).toBe("The disk is full");
    expect(noteText()).toBe("“/compact” comes back here once this box is empty.");
    find("composer-retry-send")!.click();
    await waitForSends(2);
    // The first is on its way again, and the command waits in the empty box for his Enter.
    await expect.poll(() => shown()).toBe("/compact");
    expect(noteText()).toBe("“after it” comes back here once this box is empty.");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => shown()).toBe("after it");
    await userEvent.keyboard("{Enter}");
    sends[1]!.accept();
    await waitForSends(3);
    sends[2]!.accept();
    await waitForSends(4);
    expect(reached().slice(1)).toEqual(["first", "/compact", "after it"]);
  });

  it("a refused command says why and waits while he types", async () => {
    await openChat();
    await enter("/compact");
    await type("next thing");
    await waitForSends(1);
    sends[0]!.refuse("Nothing to compact");

    await expect.poll(errorText).toBe("Nothing to compact");
    expect(noteText()).toBe("“/compact” comes back here once this box is empty.");
    await expect.poll(shown).toBe("next thing");
    expect(find("composer-retry-send")).toBeNull();
    await userEvent.keyboard("{Control>}a{/Control}{Backspace}");
    await expect.poll(() => shown()).toBe("/compact");
    expect(errorText()).toBe("Nothing to compact");
    expect(find("composer-retry-send")).not.toBeNull();
  });

  it("the app's own command runs after the message before it, and not when that one is refused", async () => {
    await openChat();
    await enter("first");
    await enter("/clear");
    await waitForSends(1);
    await settle();
    expect(commands).toEqual([]);
    sends[0]!.accept();
    await expect.poll(() => commands).toEqual(["clear"]);

    await enter("second");
    await enter("/clear");
    await waitForSends(2);
    sends[1]!.refuse("The disk is full");
    await expect.poll(() => shown()).toBe("second");
    expect(noteText()).toBe("“/clear” comes back here once this box is empty.");
    expect(commands).toEqual(["clear"]);
  });

  it("the app's own command comes back when the line drops before it", async () => {
    await openChat();
    await enter("first");
    await enter("/clear");
    await waitForSends(1);
    await act(async () => connection.disconnect());
    await expect.poll(() => shown()).toBe("/clear");
    expect(errorText()).toBe("Host offline. Reconnect to run this command.");
    expect(listed()).toEqual([["first", null]]);
    expect(commands).toEqual([]);

    await act(async () => connection.reconnect());
    sends[0]!.accept();
    await expect.poll(listed).toEqual([]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => commands).toEqual(["clear"]);
  });

  it("comes back when he opens the chat again", async () => {
    await openChat();
    await enter("first");
    await enter("second");
    await waitForSends(1);
    await mountInApp(null);
    sends[0]!.refuse("The disk is full");
    await vi.waitFor(() =>
      expect(listed()).toEqual([
        ["first", "The disk is full"],
        ["second", ""],
      ]),
    );
    await openChat();
    await expect.poll(() => shown()).toBe("first\n\nsecond");
    expect(errorText()).toBe("The disk is full");
  });

  it("Enter on the empty box sends nothing, and a double click on Send sends once", async () => {
    await openChat();
    await type("only once");
    const button = page.getByRole("button", { name: "Send message" });
    await button.dblClick();
    input().focus();
    await userEvent.keyboard("{Enter}{Enter}");
    await settle();
    sends[0]!.accept();
    await settle();
    expect(reached()).toEqual(["only once"]);
  });

  it("a finished run on the chat goes with one message, not again with an empty one", async () => {
    await openChat({ hasRun: true });
    await type("only once");
    await page.getByRole("button", { name: "Send message" }).dblClick();
    input().focus();
    await userEvent.keyboard("{Enter}");
    await settle();
    expect(reached()).toEqual(["only once"]);

    sends[0]!.refuse("The disk is full");
    await expect.poll(() => shown()).toBe("only once");
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}{Enter}");
    await waitForSends(2);
    expect(reached()[1]).toBe("");
  });

  it("each message keeps the way he sent it while the agent works", async () => {
    await openChat({ isWorking: true });
    await enter("steer this");
    await type("queue that");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await enter("steer again");
    for (let index = 0; index < 3; index += 1) {
      await expect.poll(() => sends.length).toBeGreaterThan(index);
      sends[index]!.accept();
    }
    expect(sends.map((send) => [send.text, send.behavior])).toEqual([
      ["steer this", "steer"],
      ["queue that", "queue"],
      ["steer again", "steer"],
    ]);
  });
});

it("a phone sends the second message with the button at once too", async () => {
  await page.viewport(360, 792);
  await openChat({ isPhone: true });
  const sendWithButton = async (text: string) => {
    await type(text);
    await page.getByRole("button", { name: /^Send (message|and steer)$/ }).click();
    await expect.poll(shown).toBe("");
  };
  await sendWithButton("first");
  await sendWithButton("second");
  await waitForSends(1);
  sends[0]!.accept();
  await waitForSends(2);
  expect(reached()).toEqual(["first", "second"]);
});

describe("the first message of a new chat", () => {
  /** What the box holds when the app opens again. */
  const saved = async () => {
    const { state } = JSON.parse((await AsyncStorage.getItem("paseo-drafts"))!);
    const record = state.drafts[DRAFT_KEY];
    return record?.lifecycle === "active" ? record.input.text : "";
  };
  let end: { accept: () => void; refuse: (error: Error) => void };

  async function send(text: string) {
    makeNewChat = () =>
      new Promise((accept, refuse) => {
        end = { accept, refuse };
      });
    await openChat();
    await enter(text);
    await expect.poll(shown).toBe("");
    // The store waits 200 ms between two writes.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
  }

  it("is still on the device until the host has the chat, with what he typed since", async () => {
    await send("first");
    expect(await saved()).toBe("first");
    await type("next");
    await expect.poll(saved).toBe("first\n\nnext");
    await act(async () => end.accept());
    await expect.poll(saved).toBe("next");
    expect(shown()).toBe("next");
  });

  it("is off the device once the host has the chat", async () => {
    await send("first");
    await act(async () => end.accept());
    await expect.poll(saved).toBe("");
  });

  it("comes back once when the host makes no chat", async () => {
    await send("first");
    await act(async () => end.refuse(new Error("The disk is full")));
    await expect.poll(shown).toBe("first");
    expect(await saved()).toBe("first");
    await settle();
    expect(await saved()).toBe("first");
  });
});
