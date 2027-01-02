import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { act, useEffect, useState } from "react";
import { makeMutable } from "react-native-reanimated";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { createStore } from "zustand";
import type { UserComposerAttachment, WorkspaceComposerAttachment } from "@/attachments/types";
import {
  buildWorkspaceAttachmentScopeKey,
  resetWorkspaceAttachmentsStore,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import { CommandCenterProvider } from "@/command-center/provider";
import { Composer } from "@/composer";
import { useAgentInputDraft } from "@/composer/draft/input-draft";
import { dictationStore, type DictationStatus, type DictationStoreState } from "@/dictation";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { makeChat } from "@/test/chat-family";
import { createConnectedHostClient, createHostConnection } from "@/test/connected-host";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedSessionHostClient } from "@/test/seed-session";
import { installComposerTextReader } from "../../../e2e/support/composer-text.mjs";
import { SubagentRecipientLine, useMoveToParent, useSubagentRecipient } from "./index";

const HOST = "omen";
const OTHER_HOST = "macbook";
const NAME = "battery on the Mac";
const FEATURES = { inlineAttachmentRefs: true, uploadedImageAttachments: true };

const opened = vi.hoisted(() => [] as string[]);
/** Gives the pane with this chat the focus, as opening a chat does. */
const showChat = vi.hoisted(() => ({ current: (_agentId: string) => {} }));
const buttonRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/utils/navigate-to-agent", () => ({
  navigateToAgent: ({ agentId }: { agentId: string }) => {
    opened.push(agentId);
    showChat.current(agentId);
  },
}));
vi.mock("@/components/ui/press-highlight", async () => {
  const { PressHighlight } = await import("@/components/ui/press-highlight.immediate");
  return {
    PressHighlight: (props: { testID?: string }) => {
      if (props.testID === "subagent-recipient-move") buttonRenders.count += 1;
      return <PressHighlight {...props} />;
    },
  };
});

const NO_KEYBOARD = {
  shift: makeMutable(0),
  rawHeight: makeMutable(0),
  layoutShift: makeMutable(0),
  isMoving: makeMutable(false),
  bottomInset: makeMutable(0),
};

const connections: Record<string, ReturnType<typeof createHostConnection>> = {
  [HOST]: createHostConnection(),
  [OTHER_HOST]: createHostConnection(),
};

beforeAll(async () => {
  installComposerTextReader();
  for (const [index, serverId] of [HOST, OTHER_HOST].entries()) {
    const connection = connections[serverId];
    await seedSessionHostClient(
      serverId,
      createConnectedHostClient({ serverId, features: FEATURES, connection }),
      `127.0.0.1:${6767 + index}`,
    );
    useSessionStore.getState().updateSessionServerInfo(serverId, {
      serverId,
      hostname: serverId,
      version: "0.23.0",
      features: FEATURES,
    });
  }
});
afterAll(unmountFromApp);

beforeEach(async () => {
  unmountFromApp();
  await page.viewport(1280, 800);
  opened.length = 0;
  for (const connection of Object.values(connections)) {
    if (connection.getState().status === "connected") continue;
    // A host that is back sends its list of chats, which has none of the ones made here.
    connection.reconnect();
    await settle();
  }
  useDraftStore.setState({ drafts: {}, textReplacementRequestByDraftKey: {} });
  useSessionStore.getState().setAgents(OTHER_HOST, () => new Map());
  resetWorkspaceAttachmentsStore();
});

const CHILD = { serverId: HOST, agentId: "battery" };
const PARENT = { serverId: HOST, agentId: "manager" };
const FAR_PARENT = { serverId: OTHER_HOST, agentId: "manager" };
type Chat = typeof CHILD;

const scopeOf = (workspaceId: string) =>
  buildWorkspaceAttachmentScopeKey({ serverId: HOST, workspaceId, cwd: "/repo" });
const SCOPES = { side: [scopeOf("side")], main: [scopeOf("main")] };

function ChatBox({ agentId, isFocused }: { agentId: string; isFocused: boolean }) {
  const draftKey = buildDraftStoreKey({ serverId: HOST, agentId });
  const draft = useAgentInputDraft({ draftKey });
  const workspaceId = agentId === CHILD.agentId ? "side" : "main";
  return (
    <div data-testid={`chat-${agentId}`}>
      <Composer
        agentId={agentId}
        serverId={HOST}
        workspaceId={workspaceId}
        attachmentScopeKeys={SCOPES[workspaceId]}
        dictationTarget={DICTATION_TARGETS[agentId]!}
        isPaneFocused={isFocused}
        textSource={draft.textSource}
        onChangeText={draft.editText}
        onReplaceText={draft.replaceText}
        onReturnDraft={draft.returnDraft}
        textReplacement={draft.textReplacement}
        attachments={draft.attachments}
        onChangeAttachments={draft.setAttachments}
        cwd="/repo/side"
        getDraftRevision={draft.getRevision}
        clearDraft={draft.clear}
        namesSubagent
      />
    </div>
  );
}

function Panes({ chats }: { chats: string[] }) {
  const [focused, setFocused] = useState(chats[0]);
  useEffect(() => {
    showChat.current = setFocused;
  }, []);
  return chats.map((agentId) => (
    <ChatBox key={agentId} agentId={agentId} isFocused={agentId === focused} />
  ));
}

const DICTATION_TARGETS = Object.fromEntries(
  [CHILD, PARENT].map((chat) => {
    const key = buildDraftStoreKey(chat);
    return [chat.agentId, { key, sendsTo: key, open: null }];
  }),
);

const manager = (overrides: Partial<Agent> = {}) =>
  makeChat({
    id: "manager",
    serverId: HOST,
    title: "Bible Instead: manager",
    workspaceId: "main",
    ...overrides,
  });

async function open(
  chats: string[],
  { parent = manager(), child = {} }: { parent?: Agent | null; child?: Partial<Agent> } = {},
): Promise<void> {
  const battery = makeChat({
    id: "battery",
    serverId: HOST,
    title: NAME,
    cwd: "/repo/side",
    workspaceId: "side",
    parentAgentId: "manager",
    ...child,
  });
  const agents = [battery, ...(parent ? [parent] : [])];
  useSessionStore
    .getState()
    .setAgents(HOST, () => new Map(agents.map((agent) => [agent.id, agent])));
  await mountInApp(
    <CommandCenterProvider>
      <KeyboardShiftContext.Provider value={NO_KEYBOARD}>
        <Panes chats={chats} />
      </KeyboardShiftContext.Provider>
    </CommandCenterProvider>,
  );
}

const box = (agentId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="chat-${agentId}"] [data-prompt-editor]`);
const shown = (agentId: string) => window.__readComposerText?.(box(agentId)!) ?? null;
const line = () => find("subagent-recipient")?.textContent ?? null;
const button = () => find("subagent-recipient-move");
const undo = () => find("move-to-parent-undo");
/** A move to a chat that never comes on screen waits a while for it. */
const undoOffered = () => expect.poll(undo, { timeout: 5_000 }).not.toBeNull();
const message = () => find("app-toast-message")?.textContent;
const archive = (agentId: string) =>
  useSessionStore.getState().setAgents(HOST, (agents) => {
    const next = new Map(agents);
    next.set(agentId, { ...next.get(agentId)!, archivedAt: new Date() });
    return next;
  });
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

const draftOf = (chat: Chat) => {
  const draft = useDraftStore.getState().getDraftInput(buildDraftStoreKey(chat));
  return {
    text: draft?.text ?? "",
    holds: (draft?.attachments ?? []).map((attachment) => {
      if (attachment.kind === "image") return attachment.metadata.id;
      return attachment.kind === "workspace_file" ? attachment.path : attachment.kind;
    }),
  };
};
const EMPTY = { text: "", holds: [] };

const picture = (id: string): UserComposerAttachment => ({
  kind: "image",
  metadata: {
    id,
    mimeType: "image/png",
    storageType: "web-indexeddb",
    storageKey: id,
    createdAt: 1,
    fileName: `${id}.png`,
    byteSize: 3,
  },
});
const onHost = (id: string): UserComposerAttachment => {
  const attachment = picture(id);
  if (attachment.kind === "image") attachment.metadata.uploadId = `upload-${id}`;
  return attachment;
};
const FILE: UserComposerAttachment = {
  kind: "workspace_file",
  path: "src/a.ts",
  selection: { kind: "whole_file" },
};
const seed = (chat: Chat, text: string, attachments: UserComposerAttachment[] = []) =>
  useDraftStore
    .getState()
    .saveDraftInput({ draftKey: buildDraftStoreKey(chat), draft: { text, attachments } });

async function type(agentId: string, text: string): Promise<void> {
  await expect.poll(() => box(agentId)).not.toBeNull();
  box(agentId)!.focus();
  await userEvent.keyboard(text);
  await expect.poll(() => shown(agentId)).toContain(text);
}

async function pressMove(): Promise<void> {
  await expect.poll(button).not.toBeNull();
  await act(async () => button()!.click());
}

it("names the subagent in the empty box, and above the words while he types", async () => {
  await open(["battery"]);
  await expect.poll(line).toBe(`To subagent: ${NAME}ToBible Instead: managerinstead`);
  expect(button()!.getAttribute("aria-label")).toBe("To Bible Instead: manager instead");
  expect(document.body.innerHTML).toContain("Message subagent");
  await type("battery", "try it again");
  expect(line()).toContain(`To subagent: ${NAME}`);
});

it("puts the cursor in the box for a press on the words of the line", async () => {
  await open(["battery"]);
  await expect.poll(line).not.toBeNull();
  await settle();
  box("battery")!.blur();
  const frame = find("message-input-root")!;
  const edges = frame.getBoundingClientRect();
  const words = find("subagent-recipient")!.firstElementChild!.getBoundingClientRect();
  await userEvent.click(frame, {
    position: { x: words.left - edges.left + 10, y: words.top - edges.top + words.height / 2 },
  });
  await expect.poll(() => box("battery")!.contains(document.activeElement)).toBe(true);
  expect(opened).toEqual([]);
});

it("says it short on a phone", async () => {
  await page.viewport(360, 792);
  await open(["battery"]);
  await expect.poll(line).toBe(`To subagent: ${NAME}Toparentinstead`);
  expect(button()!.getAttribute("aria-label")).toBe("To Bible Instead: manager instead");
  await expect.poll(() => document.body.innerHTML).toContain("Message this subagent");
});

it("leaves a main agent's box as it is", async () => {
  await open(["manager"]);
  await expect.poll(() => box("manager")).not.toBeNull();
  expect(line()).toBeNull();
  expect(document.body.innerHTML).not.toContain("subagent");
});

it("draws nothing of the line anew while he types", async () => {
  await open(["battery"]);
  await expect.poll(button).not.toBeNull();
  await settle();
  const before = buttonRenders.count;
  expect(before).toBeGreaterThan(0);
  await type("battery", "twelve words");
  await settle();
  expect(buttonRenders.count).toBe(before);
});

it("moves words, photo and file under what the other box held, with the cursor behind them", async () => {
  seed(PARENT, "ship it [Image #1]", [picture("cat")]);
  const looks = 'look [Image #1] at @"src/b.ts" ';
  seed(CHILD, looks, [picture("dog"), FILE]);
  await open(["battery", "manager"]);
  await expect.poll(() => shown("battery")).toBe(looks);
  await pressMove();

  const joined = 'ship it [Image #1]\n\nlook [Image #2] at @"/repo/side/src/b.ts" ';
  await expect.poll(() => shown("manager")).toBe(joined);
  // The parent works in another folder, so the files keep their place.
  await expect
    .poll(() => draftOf(PARENT))
    .toEqual({
      text: joined,
      holds: ["cat", "dog", "/repo/side/src/a.ts"],
    });
  await expect.poll(() => draftOf(CHILD)).toEqual(EMPTY);
  await expect.poll(() => shown("battery")).toBe("");
  await expect.poll(() => box("manager")!.contains(document.activeElement)).toBe(true);
  await userEvent.keyboard("!");
  await expect.poll(() => shown("manager")).toBe(`${joined}!`);
});

it("takes the letter he typed right before the press", async () => {
  await open(["battery", "manager"]);
  await type("battery", "loo");
  await userEvent.keyboard("k");
  await pressMove();
  await expect.poll(() => shown("manager")).toBe("look");
  await settle();
  await expect.poll(() => draftOf(CHILD)).toEqual(EMPTY);
});

it("Undo puts both boxes back", async () => {
  seed(PARENT, "ship it");
  seed(CHILD, "look [Image #1]", [picture("dog")]);
  await open(["battery", "manager"]);
  await pressMove();
  await expect.poll(() => shown("manager")).toBe("ship it\n\nlook [Image #1]");
  await undoOffered();
  await act(async () => undo()!.click());
  await expect.poll(() => shown("battery")).toBe("look [Image #1]");
  await expect.poll(() => shown("manager")).toBe("ship it");
  await expect.poll(() => draftOf(CHILD)).toEqual({ text: "look [Image #1]", holds: ["dog"] });
  await expect.poll(() => draftOf(PARENT)).toEqual({ text: "ship it", holds: [] });
});

it("Undo leaves no second copy after the host took a copy of the photo", async () => {
  seed(CHILD, "look [Image #1]", [onHost("dog")]);
  await open(["battery"]);
  await pressMove();
  await undoOffered();
  const key = buildDraftStoreKey(PARENT);
  // The subagent's copy on the host goes with the subagent's draft.
  await expect
    .poll(() => useDraftStore.getState().getDraftInput(key)?.attachments)
    .toEqual([picture("dog")]);
  seed(PARENT, "look [Image #1]", [onHost("dog")]);
  await act(async () => undo()!.click());
  await expect.poll(() => draftOf(PARENT)).toEqual(EMPTY);
  await expect.poll(() => draftOf(CHILD)).toEqual({ text: "look [Image #1]", holds: ["dog"] });
});

const QUOTE: WorkspaceComposerAttachment = {
  kind: "forge.change_request_comment",
  id: "comment-1",
  title: "A comment",
  text: "Check the fan too",
};
const REVIEW: WorkspaceComposerAttachment = {
  kind: "review",
  reviewDraftKey: "side",
  commentCount: 1,
  attachment: {
    type: "review",
    mimeType: "application/paseo-review",
    cwd: "/repo/side",
    mode: "uncommitted",
    comments: [],
  },
};
const quotesIn = (workspaceId: string) =>
  useWorkspaceAttachmentsStore.getState().attachmentsByScope[scopeOf(workspaceId)] ?? [];
const quote = (attachment: WorkspaceComposerAttachment) =>
  useWorkspaceAttachmentsStore
    .getState()
    .addWorkspaceAttachment({ scopeKey: scopeOf("side"), attachment });

it("takes a quote to the other workspace, and back with Undo", async () => {
  quote(QUOTE);
  await open(["battery"]);
  await pressMove();
  await expect.poll(() => quotesIn("main")).toEqual([QUOTE]);
  await expect.poll(() => quotesIn("side")).toEqual([]);
  await undoOffered();
  await act(async () => undo()!.click());
  await expect.poll(() => quotesIn("main")).toEqual([]);
  await expect.poll(() => quotesIn("side")).toEqual([QUOTE]);
});

it("leaves a quote where both boxes show it", async () => {
  quote(QUOTE);
  seed(CHILD, "look");
  await open(["battery"], { parent: manager({ workspaceId: "side" }) });
  await pressMove();
  await expect.poll(() => draftOf(PARENT).text).toBe("look");
  expect(quotesIn("side")).toEqual([QUOTE]);
});

it("moves nothing when review comments would stay behind, and says so", async () => {
  quote(REVIEW);
  seed(CHILD, "look");
  await open(["battery"]);
  await pressMove();
  await expect.poll(message).toContain("belong to another workspace than Bible Instead: manager");
  expect(draftOf(CHILD).text).toBe("look");
  expect(draftOf(PARENT)).toEqual(EMPTY);
});

it("Undo leaves the words with the main agent when the subagent is archived by then", async () => {
  seed(CHILD, "look");
  await open(["battery"]);
  await pressMove();
  await undoOffered();
  archive("battery");
  await act(async () => undo()!.click());
  await expect.poll(message).toContain("The subagent is archived");
  expect(draftOf(PARENT).text).toBe("look");
  await expect.poll(() => draftOf(CHILD)).toEqual(EMPTY);
});

it("Undo never takes away what he wrote in the other box since", async () => {
  seed(CHILD, "look");
  await open(["battery", "manager"]);
  await pressMove();
  await expect.poll(() => shown("manager")).toBe("look");
  await type("manager", " here");
  const written = shown("manager");
  await act(async () => undo()!.click());
  await expect.poll(() => shown("battery")).toBe("look");
  expect(shown("manager")).toBe(written);
});

it("reaches a chat that is not on screen, and opens it", async () => {
  seed(CHILD, "look");
  await open(["battery"]);
  await pressMove();
  await expect.poll(() => opened).toEqual(["manager"]);
  await expect.poll(() => draftOf(PARENT)).toEqual({ text: "look", holds: [] });
  await undoOffered();
  await expect.poll(() => draftOf(CHILD)).toEqual(EMPTY);
});

it("moves the words once for two presses", async () => {
  seed(CHILD, "look");
  await open(["battery"]);
  await pressMove();
  await expect.poll(() => draftOf(PARENT).text).toBe("look");
  await pressMove();
  await undoOffered();
  expect(draftOf(PARENT).text).toBe("look");
});

it("Undo adds nothing to a box he wrote in while the other chat opened", async () => {
  seed(CHILD, "look");
  await open(["battery"]);
  await pressMove();
  await expect.poll(() => draftOf(PARENT).text).toBe("look");
  await type("battery", " now");
  const written = shown("battery");
  await undoOffered();
  expect(shown("battery")).toBe(written);
  await act(async () => undo()!.click());
  await expect.poll(() => draftOf(PARENT), { timeout: 5_000 }).toEqual(EMPTY);
  expect(shown("battery")).toBe(written);
});

it("empties the box only once the cursor is in the other one", async () => {
  seed(CHILD, "look");
  await open(["battery", "manager"]);
  await expect.poll(() => shown("battery")).toBe("look");
  let leftBehind: string | null = null;
  box("manager")!.addEventListener("focusin", () => (leftBehind = shown("battery")), {
    once: true,
  });
  await pressMove();
  await expect.poll(() => leftBehind).toBe("look");
  await expect.poll(() => shown("battery")).toBe("");
});

it("an empty box only opens the other chat", async () => {
  await open(["battery"]);
  await pressMove();
  await expect.poll(() => opened).toEqual(["manager"]);
  expect(undo()).toBeNull();
});

const voice = createStore<DictationStoreState>(() => dictationStore.getInitialState());
const say = (kind: DictationStatus["kind"]) =>
  act(async () =>
    voice.setState({
      sessionsByTargetKey: {
        [buildDraftStoreKey(CHILD)]: {
          target: DICTATION_TARGETS[CHILD.agentId]!,
          status: { kind },
          failureReason: null,
          canSaveRecording: false,
          duration: 0,
          volume: 0,
        },
      },
    }),
  );
const attachFailures = { current: 0 };
const NO_WORD = Promise.resolve();
const lastLetter = { current: NO_WORD };
const finishWord = () => lastLetter.current;
const NOTHING_ATTACHED: UserComposerAttachment[] = [];
const ignoreMoved = () => {};

/** The line on its own, for a message that is not whole yet. */
function Line({ isAttaching }: { isAttaching: boolean }) {
  const recipient = useSubagentRecipient(HOST, CHILD.agentId, true);
  const { move, isWaiting } = useMoveToParent({
    ...CHILD,
    workspaceId: "side",
    cwd: "/repo/side",
    recipient,
    attachments: NOTHING_ATTACHED,
    isAttaching,
    attachFailures,
    dictationKey: buildDraftStoreKey(CHILD),
    finishWord,
    onMoved: ignoreMoved,
  });
  if (!recipient) return null;
  return <SubagentRecipientLine recipient={recipient} isMoving={isWaiting} onMove={move} />;
}

async function openLine(isAttaching: boolean): Promise<(isAttaching: boolean) => Promise<void>> {
  attachFailures.current = 0;
  seed(CHILD, "look");
  await open([]);
  let change = (_next: boolean) => {};
  function Holder() {
    const [attaching, setAttaching] = useState(isAttaching);
    change = setAttaching;
    return <Line isAttaching={attaching} />;
  }
  await mountInApp(<Holder />);
  return (next) => act(async () => change(next));
}

it("moves the words once for a double tap, before his last letter is in", async () => {
  let heard = () => {};
  lastLetter.current = new Promise((resolve) => (heard = resolve));
  onTestFinished(() => {
    lastLetter.current = NO_WORD;
  });
  await openLine(false);
  await pressMove();
  await settle();
  await pressMove();
  await settle();
  expect(draftOf(PARENT)).toEqual(EMPTY);
  await act(async () => heard());
  await undoOffered();
  await expect.poll(() => draftOf(PARENT).text).toBe("look");
  await expect.poll(() => draftOf(CHILD)).toEqual(EMPTY);
});

it("waits for a photo that still loads, and stays put when it fails", async () => {
  let attach = await openLine(true);
  await pressMove();
  await settle();
  expect(draftOf(PARENT)).toEqual(EMPTY);
  seed(CHILD, "look [Image #1]", [picture("dog")]);
  await attach(false);
  await expect.poll(() => draftOf(PARENT)).toEqual({ text: "look [Image #1]", holds: ["dog"] });

  useDraftStore.setState({ drafts: {}, textReplacementRequestByDraftKey: {} });
  opened.length = 0;
  attach = await openLine(true);
  await pressMove();
  attachFailures.current += 1;
  await attach(false);
  await settle();
  expect(draftOf(PARENT)).toEqual(EMPTY);
  expect(draftOf(CHILD).text).toBe("look");
  expect(opened).toEqual([]);
});

it("says so when the main agent goes while the message still loads", async () => {
  for (const leave of [() => archive("manager"), () => connections[HOST]!.disconnect()]) {
    const attach = await openLine(true);
    await pressMove();
    await act(async () => leave());
    await expect.poll(message).toMatch(/is archived\. Nothing moved|omen/);
    await attach(false);
    await settle();
    expect(draftOf(PARENT)).toEqual(EMPTY);
    expect(draftOf(CHILD).text).toBe("look");
  }
});

it("takes back the send of a recording whose words are still being written", async () => {
  vi.spyOn(dictationStore, "getState").mockImplementation(voice.getState);
  vi.spyOn(dictationStore, "subscribe").mockImplementation(voice.subscribe);
  const keepInBox = vi.spyOn(dictationStore, "keepInBox");
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  await say("uploading");
  await openLine(false);
  await pressMove();
  expect(keepInBox).toHaveBeenCalledWith(buildDraftStoreKey(CHILD));
  await say("idle");
});

it("ends a recording and takes its words along, and stays put when that fails", async () => {
  vi.spyOn(dictationStore, "getState").mockImplementation(voice.getState);
  vi.spyOn(dictationStore, "subscribe").mockImplementation(voice.subscribe);
  const confirm = vi.spyOn(dictationStore, "confirm").mockImplementation(async () => {
    await say("uploading");
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });

  await say("recording");
  await openLine(false);
  await pressMove();
  expect(confirm).toHaveBeenCalledWith(buildDraftStoreKey(CHILD), { autoSend: false });
  await settle();
  expect(draftOf(PARENT)).toEqual(EMPTY);
  seed(CHILD, "look here");
  await say("idle");
  await expect.poll(() => draftOf(PARENT).text).toBe("look here");

  useDraftStore.setState({ drafts: {}, textReplacementRequestByDraftKey: {} });
  await say("recording");
  await openLine(false);
  await pressMove();
  await say("failed");
  // The recording asks what to do with it, so the way out waits for that answer.
  await expect.poll(button).toBeNull();
  await say("idle");
  await settle();
  expect(draftOf(CHILD).text).toBe("look");
  expect(draftOf(PARENT)).toEqual(EMPTY);
});

it("has no button when the main agent is archived, gone or away, and still names the subagent", async () => {
  for (const parent of [manager({ archivedAt: new Date() }), null]) {
    await open(["battery"], { parent });
    await expect.poll(line).toBe(`To subagent: ${NAME}`);
  }
  await open(["battery"]);
  await expect.poll(button).not.toBeNull();
  await act(async () => connections[HOST]!.disconnect());
  await expect.poll(line).toBe(`To subagent: ${NAME}`);
});

it("takes words to a main agent on another computer, but not files only this one has", async () => {
  const child = {
    parentAgentId: null,
    labels: { [PARENT_AGENT_ID_LABEL]: "manager", [PARENT_SERVER_ID_LABEL]: OTHER_HOST },
  };
  useSessionStore
    .getState()
    .setAgents(OTHER_HOST, () => new Map([["manager", manager({ serverId: OTHER_HOST })]]));
  for (const [text, files] of [
    ["look", [FILE]],
    ['look at @"src/a.ts" ', []],
  ] as const) {
    seed(CHILD, text, [...files]);
    await open(["battery"], { parent: null, child });
    await pressMove();
    await expect.poll(message).toContain("on another computer than Bible Instead: manager");
    expect(draftOf(CHILD).text).toBe(text);
    expect(draftOf(FAR_PARENT)).toEqual(EMPTY);
  }

  seed(CHILD, "look");
  await settle();
  await pressMove();
  await expect.poll(() => draftOf(FAR_PARENT).text).toBe("look");
});
