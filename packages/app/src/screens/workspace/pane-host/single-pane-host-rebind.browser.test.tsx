import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { AgentQueueCollection, type PaseoAgentQueueItem } from "@getpaseo/client";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { SessionOutboundMessage, UploadedFileAttachment } from "@getpaseo/protocol/messages";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  option,
  record,
} from "fast-check";
import React, { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Dimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { AgentQueueModel } from "@/agent-queue";
import type { UserComposerAttachment } from "@/attachments/types";
import { CommandCenterProvider } from "@/command-center/provider";
import { agentComposer } from "@/composer/agent-composer";
import { lastSeenKey, useLastSeenStore } from "@/composer/last-seen/store";
import type { OutboxEntry } from "@/composer/outbox/model";
import { useOutboxStore } from "@/composer/outbox/store";
import { useDraftStore, type DraftInput } from "@/stores/draft-store";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreActionsProvider } from "@/core-actions";
import { i18n } from "@/i18n/i18next";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import {
  getHostRuntimeStore,
  HostRuntimeStoreProvider,
  type HostRuntimeStore,
} from "@/runtime/host-runtime";
import {
  ComposerEditingSessionsProvider,
  WorkspaceComposerEditingSessionsProvider,
} from "@/composer/editing-session";
import { SheetPaneHostProvider } from "@/screens/workspace/sheet-pane/host";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useSessionStore, type Agent, type DaemonServerInfo } from "@/stores/session-store";
import { createDeferred, type Deferred } from "@/test-utils/deferred";
import { createTestIdleAgent } from "@/test/agent";
import {
  connectHostRuntime,
  createConnectedHostClient,
  createHostConnection,
} from "@/test/connected-host";
import { PENDING_VIEWED_TIMELINE } from "@/test/viewed-timeline";
import type { StreamItem } from "@/types/stream";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { createTestWorkspaceScreenModel } from "@/workspace/screen-model/testing";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { SinglePaneHost } from "./single-pane-host";

// The phone shell: one pane host that takes the next workspace in place. Web always draws the split
// layout, so the host is mounted here the way a phone's workspace body mounts it.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// The messages the host holds, for a test that gives it some.
const heldQueue = vi.hoisted(() => ({
  current: null as Pick<AgentQueueModel, "getSnapshot" | "withdraw"> | null,
}));
vi.mock("@/agent-queue", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/agent-queue")>();
  const useAgentQueue: typeof real.useAgentQueue = (serverId, agentId) => {
    const host = real.useAgentQueue(serverId, agentId);
    if (!heldQueue.current) return host;
    const model = heldQueue.current as AgentQueueModel;
    return { model, queue: model.getSnapshot() };
  };
  return { ...real, useAgentQueue };
});
// Voice mode, for a test that presses its button.
const fakeVoice = vi.hoisted(() => ({ current: null as VoiceContextValue | null }));
// A factory runs before the imports of this file, so it has to load the sheet itself.
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/phone-sheet")),
}));
vi.mock("@/contexts/voice-context", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/contexts/voice-context")>();
  const useVoiceOptional: typeof real.useVoiceOptional = () => {
    const voice = real.useVoiceOptional();
    return fakeVoice.current ?? voice;
  };
  return { ...real, useVoiceOptional };
});
type VoiceContextValue = NonNullable<
  ReturnType<typeof import("@/contexts/voice-context").useVoiceOptional>
>;
const IDLE_VOICE: VoiceContextValue = {
  phase: "disabled",
  isVoiceMode: false,
  isVoiceSwitching: false,
  isMuted: false,
  activeServerId: null,
  activeAgentId: null,
  listenState: null,
  liveText: "",
  waitingForOver: false,
  startVoice: async () => {},
  stopVoice: async () => {},
  isVoiceModeForAgent: () => false,
  toggleMute: () => {},
  wake: () => {},
};
ensurePanelsRegistered();

const SERVER_ID = "srv-rebind";
const SHEET_PANE_HOST = { isWorkspaceFocused: true };
const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const GESTURE_ROOT_STYLE = { flex: 1, display: "flex" } as const;

interface TestWorkspace {
  workspace: WorkspaceRef;
  agentId: string;
}

function testWorkspace(name: string): TestWorkspace {
  return { workspace: workspaceRef(SERVER_ID, `ws-${name}`), agentId: `agent-${name}` };
}

let A = testWorkspace("a");
let B = testWorkspace("b");

function tab(tabId: string, target: WorkspaceTabTarget): WorkspaceTabDescriptor {
  return { key: tabId, tabId, kind: target.kind, target, state: undefined };
}

function agentTab(from: TestWorkspace): WorkspaceTabDescriptor {
  return tab(`tab-${from.agentId}`, { kind: "agent", agentId: from.agentId });
}

interface Shown {
  in: TestWorkspace;
  tabs: WorkspaceTabDescriptor[];
  activeTabId: string;
}

let container: HTMLDivElement;
let root: Root;
let runtimeStore: HostRuntimeStore;
let queryClient: QueryClient;
let screenModels: Map<string, ReturnType<typeof createTestWorkspaceScreenModel>>;
let workspaceCounter = 0;

function screenModel(workspace: WorkspaceRef) {
  let model = screenModels.get(workspace.key);
  if (!model) {
    model = createTestWorkspaceScreenModel(workspace);
    screenModels.set(workspace.key, model);
  }
  return model;
}

// Reads the screen in the very commit a switch produces, before any effect can clean it up.
let readCommit: (() => void) | null = null;

function CommitProbe() {
  useLayoutEffect(() => {
    readCommit?.();
  });
  return null;
}

/** What the app root provides, once for every workspace the pane host shows. */
function AppServices({ children }: { children: ReactNode }) {
  return (
    <GestureHandlerRootView style={GESTURE_ROOT_STYLE}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeStoreProvider store={runtimeStore}>
          <I18nextProvider i18n={i18n}>
            <SafeAreaProvider initialMetrics={SAFE_AREA}>{children}</SafeAreaProvider>
          </I18nextProvider>
        </HostRuntimeStoreProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

function OverlayHosts({ children }: { children: ReactNode }) {
  return (
    <CoreActionsProvider>
      <ToastProvider>
        <PortalProvider>
          <BottomSheetModalProvider>
            {children}
            <PortalHost name="modal" />
          </BottomSheetModalProvider>
        </PortalProvider>
      </ToastProvider>
    </CoreActionsProvider>
  );
}

function ShellEnvironment({ children }: { children: ReactNode }) {
  return (
    <KeyboardShiftProvider>
      <ViewportProvider>
        <CommandCenterProvider>{children}</CommandCenterProvider>
      </ViewportProvider>
    </KeyboardShiftProvider>
  );
}

/** What the workspace screen provides: it follows the workspace on screen. */
function ShownWorkspace({
  workspace,
  tabIds,
  children,
}: {
  workspace: WorkspaceRef;
  tabIds: string[];
  children: ReactNode;
}) {
  return (
    <WorkspaceProvider workspace={workspace}>
      <WorkspaceScreenModelProvider model={screenModel(workspace)}>
        <SheetPaneHostProvider value={SHEET_PANE_HOST}>
          <ComposerEditingSessionsProvider>
            <WorkspaceComposerEditingSessionsProvider workspaceKey={workspace.key} tabIds={tabIds}>
              {children}
            </WorkspaceComposerEditingSessionsProvider>
          </ComposerEditingSessionsProvider>
        </SheetPaneHostProvider>
      </WorkspaceScreenModelProvider>
    </WorkspaceProvider>
  );
}

function paneStateFor(tabs: WorkspaceTabDescriptor[], activeTabId: string) {
  const derived = tabs.map((descriptor) => ({ descriptor }));
  return {
    pane: null,
    tabs: derived,
    focusedTabId: activeTabId,
    activeTabId,
    activeTab: derived.find((entry) => entry.descriptor.tabId === activeTabId) ?? null,
  };
}

function renderShown({ in: from, tabs, activeTabId }: Shown) {
  const tabIds = tabs.map((descriptor) => descriptor.tabId);
  root.render(
    <AppServices>
      <OverlayHosts>
        <ShellEnvironment>
          <ShownWorkspace workspace={from.workspace} tabIds={tabIds}>
            <SinglePaneHost
              paneState={paneStateFor(tabs, activeTabId)}
              isWorkspaceFocused
              paneFocusSuspended={false}
              switchDestination={null}
            />
            <CommitProbe />
          </ShownWorkspace>
        </ShellEnvironment>
      </OverlayHosts>
    </AppServices>,
  );
}

async function show(shown: Shown) {
  await act(async () => renderShown(shown));
}

function onlyTabOf(from: TestWorkspace): Shown {
  const only = agentTab(from);
  return { in: from, tabs: [only], activeTabId: only.tabId };
}

function showAgent(from: TestWorkspace) {
  return show(onlyTabOf(from));
}

function userMessage(agentId: string): StreamItem {
  return {
    kind: "user_message",
    id: `message-${agentId}`,
    messageId: `message-${agentId}`,
    text: `history of ${agentId}`,
    timestamp: new Date("2026-12-01T00:00:00.000Z"),
  };
}

function seedAgent(from: TestWorkspace, options: Partial<Agent> = {}) {
  const agent = createTestIdleAgent({
    serverId: SERVER_ID,
    id: from.agentId,
    workspaceId: from.workspace.workspaceId,
    title: from.agentId,
    model: "claude-opus-4-6",
  });
  const store = useSessionStore.getState();
  const agents = store.sessions[SERVER_ID]?.agents ?? new Map();
  store.setAgents(SERVER_ID, new Map([...agents, [agent.id, { ...agent, ...options }]]));
  store.applyAgentTimelineResponseState(SERVER_ID, agent.id, {
    items: [userMessage(agent.id)],
    head: [],
    range: null,
    older: "none",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

function seedSubagent(parent: TestWorkspace) {
  const agent = createTestIdleAgent({
    serverId: SERVER_ID,
    id: `child-${parent.agentId}`,
    workspaceId: parent.workspace.workspaceId,
    title: `child of ${parent.agentId}`,
  });
  const child = {
    ...agent,
    parentAgentId: parent.agentId,
    labels: { [PARENT_AGENT_ID_LABEL]: parent.agentId },
  };
  const store = useSessionStore.getState();
  const agents = store.sessions[SERVER_ID]?.agents ?? new Map();
  store.setAgents(SERVER_ID, new Map([...agents, [child.id, child]]));
}

const REWINDABLE: Agent["capabilities"] = {
  supportsStreaming: true,
  supportsSessionPersistence: true,
  supportsDynamicModes: true,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: true,
  supportsRewindConversation: true,
};

/** A history long enough to scroll, ending in the agent's usual message. */
function seedHistory(agentId: string, earlier: number, last = userMessage(agentId)) {
  const items = Array.from({ length: earlier }, (_, index) => ({
    ...userMessage(agentId),
    id: `earlier-${index}-${agentId}`,
    messageId: `earlier-${index}-${agentId}`,
    text: `earlier message ${index}`,
  }));
  useSessionStore.getState().applyAgentTimelineResponseState(SERVER_ID, agentId, {
    items: [...items, last],
    head: [],
    range: null,
    older: "none",
    newer: false,
    synchronized: true,
    acknowledgedClientMessageIds: [],
  });
}

async function nextFrames() {
  await act(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

async function scrollableTimeline(): Promise<HTMLElement> {
  // The timeline's own scroller, which the web renderer names.
  const find = () => document.querySelector<HTMLElement>('[id^="agent-chat-scroll-web-"]');
  await expect
    .poll(() => {
      const list = find();
      return list && list.scrollHeight > list.clientHeight + 200 && list.scrollTop > 0;
    })
    .toBe(true);
  return find()!;
}

/** Switches to another workspace's agent and waits until its history is on screen. */
async function switchTo(to: TestWorkspace) {
  await showAgent(to);
  await expect.element(page.getByText(`history of ${to.agentId}`)).toBeVisible();
}

/** Switches, and returns what `read` saw in the first commit of the new agent. */
async function firstFrameOfSwitch<T>(to: TestWorkspace, read: () => T): Promise<T> {
  const frames: T[] = [];
  readCommit = () => frames.push(read());
  await showAgent(to);
  readCommit = null;
  return frames[0]!;
}

function onScreen(testId: string): boolean {
  return [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].some((node) =>
    node.checkVisibility(),
  );
}

function pasteFile(file: File) {
  const clipboardData = new DataTransfer();
  clipboardData.items.add(file);
  composerTextbox().dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  );
}

/**
 * Stands in for the microphone until the test ends: a silent stream the recorder can read,
 * handed out once `opened` settles.
 */
function fakeMicrophone(opened: Promise<void> = Promise.resolve()) {
  const context = new AudioContext();
  const { stream } = context.createMediaStreamDestination();
  const requested = createDeferred();
  const tracks: MediaStreamTrack[] = [];
  Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
    configurable: true,
    value: async () => {
      requested.resolve();
      await opened;
      const opening = stream.clone();
      tracks.push(...opening.getTracks());
      return opening;
    },
  });
  onTestFinished(async () => {
    Reflect.deleteProperty(navigator.mediaDevices, "getUserMedia");
    await context.close();
  });
  const trackStates = () => tracks.map((track) => track.readyState);
  return { requested: requested.promise, trackStates };
}

/** A daemon that takes dictated audio and never gets round to the transcript. */
function fakeDictationDaemon() {
  const listeners = new Set<(message: SessionOutboundMessage) => void>();
  const chunkStreams: string[] = [];
  const finishing: string[] = [];
  const started: string[] = [];
  const cancelled: string[] = [];
  const answers: Partial<DaemonClient> = {
    subscribeRawMessages: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    startDictationStream: async (dictationId) => {
      started.push(dictationId);
    },
    sendDictationStreamChunk: (dictationId, seq) => {
      chunkStreams.push(dictationId);
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({ type: "dictation_stream_ack", payload: { dictationId, ackSeq: seq } });
        }
      });
    },
    finishDictationStream: (dictationId) => {
      finishing.push(dictationId);
      return new Promise(() => {});
    },
    cancelDictationStream: (dictationId) => {
      cancelled.push(dictationId);
    },
  };
  return { answers, started, chunkStreams, finishing, cancelled };
}

/**
 * A recorder whose last audio arrives when the test says. Its bytes are not WAV, so dictation asks
 * the browser to decode them, and the answer is the test's to give. Stands in until the test ends.
 */
function fakeRecorder() {
  const { createMediaStreamSource, decodeAudioData } = AudioContext.prototype;
  const realRecorder = window.MediaRecorder;
  const decodeRequested = createDeferred();
  const decoded = createDeferred<AudioBuffer>();
  const recordings: HeldRecorder[] = [];

  class HeldRecorder extends EventTarget {
    readonly mimeType = "audio/wav";
    state = "inactive";
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    start() {
      this.state = "recording";
      recordings.push(this);
    }
    stop() {
      this.state = "inactive";
    }
  }

  // Without a stream source, dictation records through MediaRecorder.
  AudioContext.prototype.createMediaStreamSource = () => {
    throw new Error("No stream source");
  };
  AudioContext.prototype.decodeAudioData = () => {
    decodeRequested.resolve();
    return decoded.promise;
  };
  Object.defineProperty(window, "MediaRecorder", { configurable: true, value: HeldRecorder });
  onTestFinished(() => {
    Object.assign(AudioContext.prototype, { createMediaStreamSource, decodeAudioData });
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: realRecorder });
  });

  return {
    async handOver() {
      const [recording] = recordings;
      recording.ondataavailable?.({ data: new Blob(["compressed audio"]) });
      recording.dispatchEvent(new Event("stop"));
      await decodeRequested.promise;
      // One second of silence. Dictation passes it on in microtasks, all done by the next frame.
      decoded.resolve(new AudioBuffer({ length: 16_000, sampleRate: 16_000 }));
      await nextFrames();
    },
  };
}

/** A daemon with one saved profile, for the first of its models. */
function daemonWithProfile(): Partial<DaemonClient> {
  const config = MutableDaemonConfigSchema.parse({
    mcp: { injectIntoAgents: false },
    agentProfiles: [{ id: "review", name: "Review", provider: "claude", model: "claude-opus-4-6" }],
  });
  return {
    getDaemonConfig: async () => ({ requestId: "config", config }),
    // Saving a profile from a model also switches the agent to that model.
    setAgentModel: async () => {},
    patchDaemonConfig: async (patch) => ({
      requestId: "config",
      config: MutableDaemonConfigSchema.parse({ ...config, ...patch }),
    }),
  };
}

async function connect(
  answers?: Partial<DaemonClient>,
  features?: Partial<
    Record<
      | "agentProfiles"
      | "agentConfigApply"
      | "agentMessageQueue"
      | "agentQueueControls"
      | "agentDraftSync"
      | "inlineAttachmentRefs",
      boolean
    >
  >,
) {
  const client = createConnectedHostClient({
    serverId: SERVER_ID,
    features: { providersSnapshot: true },
    connection: createHostConnection(),
    answers: {
      getProvidersSnapshot: async () => ({
        requestId: "providers",
        generatedAt: "2026-12-01T00:00:00.000Z",
        entries: [
          {
            provider: "claude",
            status: "ready",
            enabled: true,
            models: [
              { provider: "claude", id: "claude-opus-4-6", label: "Opus" },
              { provider: "claude", id: "claude-long", label: "Sonnet 4.6 1M" },
            ],
          },
        ],
      }),
      clearAgentAttention: async () => {},
      ...answers,
    },
  });
  runtimeStore = await connectHostRuntime({ serverId: SERVER_ID, client });
  // The to-send list asks the app's own store for the host.
  vi.spyOn(getHostRuntimeStore(), "getClient").mockReturnValue(client);
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client, 1);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "devbox",
    version: "0.23.0",
    features: { providersSnapshot: true, timelineRewindOperations: true, ...features },
    capabilities: {
      voice: {
        dictation: { enabled: true, reason: "" },
        voice: { enabled: false, reason: "" },
      },
    },
  });
  store.setViewedTimelineSync(SERVER_ID, {
    ...PENDING_VIEWED_TIMELINE,
    getAgentTimelineStatus: () => "ready",
  });
  seedAgent(A);
  seedAgent(B);
}

beforeEach(async () => {
  await page.viewport(390, 844);
  // Drafts and editing sessions outlive a test, so every test works in workspaces of its own.
  workspaceCounter += 1;
  A = testWorkspace(`a${workspaceCounter}`);
  B = testWorkspace(`b${workspaceCounter}`);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  screenModels = new Map();
  container = document.createElement("div");
  container.style.cssText = "position:relative;width:390px;height:800px;display:flex";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const model of screenModels.values()) model.dispose();
  container.remove();
  runtimeStore.syncHosts([]);
  useSessionStore.getState().clearSession(SERVER_ID);
});

function visible(testId: string): HTMLElement {
  const nodes = [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
  const shown = nodes.filter((node) => node.checkVisibility());
  if (shown.length !== 1) throw new Error(`Expected one visible ${testId}, found ${shown.length}`);
  return shown[0]!;
}

function composer() {
  return visible("message-input-root");
}

function composerTextbox(): HTMLElement {
  const textbox = composer().querySelector<HTMLElement>('[role="textbox"]');
  if (!textbox) throw new Error("The composer has no textbox");
  return textbox;
}

function composerText(): string {
  const copy = composerTextbox().cloneNode(true) as HTMLElement;
  for (const placeholder of copy.querySelectorAll(".cm-placeholder")) placeholder.remove();
  return copy.textContent ?? "";
}

async function typeInComposer(text: string) {
  await userEvent.click(composerTextbox());
  await userEvent.keyboard(text);
  await expect.poll(composerText).toContain(text);
}

it("shortens the hint of the empty message box on a small phone with large text", async () => {
  await page.viewport(360, 844);
  const size = { width: 360, height: 844, scale: 1, fontScale: 1.3 };
  const spy = vi.spyOn(Dimensions, "get").mockReturnValue(size);
  onTestFinished(() => spy.mockRestore());
  await connect();
  await showAgent(A);
  expect(composerTextbox().getAttribute("aria-placeholder")).toBe("Message, @ or /");
});

describe("a pane host that takes the next workspace in place", () => {
  it("keeps the composer mounted and gives the next agent its own timeline", async () => {
    await connect();
    await showAgent(A);
    await expect.element(page.getByText(`history of ${A.agentId}`)).toBeVisible();
    const kept = {
      composer: composer(),
      textbox: composerTextbox(),
      model: visible("combined-model-selector"),
    };
    const timeline = visible("agent-chat-scroll");

    await showAgent(B);

    await expect.element(page.getByText(`history of ${B.agentId}`)).toBeVisible();
    expect(composer()).toBe(kept.composer);
    expect(composerTextbox()).toBe(kept.textbox);
    expect(visible("combined-model-selector")).toBe(kept.model);
    expect(visible("agent-chat-scroll")).not.toBe(timeline);
    expect(page.getByText(`history of ${A.agentId}`).query()).toBeNull();
  });

  it("gives each agent its own draft and caret from the first frame", async () => {
    await connect();
    await switchTo(A);
    await typeInComposer("hello world");
    await userEvent.keyboard("{ArrowLeft}".repeat(6));

    await expect(firstFrameOfSwitch(B, composerText)).resolves.toBe("");
    await typeInComposer("for b");

    await expect(firstFrameOfSwitch(A, composerText)).resolves.toBe("hello world");
    composerTextbox().focus();
    await userEvent.keyboard("X");
    await expect.poll(composerText).toBe("helloX world");

    await expect(firstFrameOfSwitch(B, composerText)).resolves.toBe("for b");
  });

  it("does not hand the focused composer to the next agent", async () => {
    await connect();
    await switchTo(A);
    await typeInComposer("typing");
    expect(composer().contains(document.activeElement)).toBe(true);

    await switchTo(B);

    expect(composer().contains(document.activeElement)).toBe(false);
  });

  it("keeps a send error with the agent that failed", async () => {
    await connect({
      sendAgentMessage: async () => {
        throw new Error("The host refused the message");
      },
    });
    await switchTo(A);
    await typeInComposer("first");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("The host refused the message")).toBeVisible();

    await expect(firstFrameOfSwitch(B, () => onScreen("composer-error"))).resolves.toBe(false);
    expect(onScreen("composer-error")).toBe(false);
  });

  it("finishes a send that is still on its way with the agent it was for", async () => {
    const slow = createDeferred<Awaited<ReturnType<DaemonClient["sendAgentMessage"]>>>();
    const sent: string[] = [];
    await connect({
      sendAgentMessage: async (agentId, text) => {
        sent.push(`${agentId}: ${text}`);
        return agentId === A.agentId ? slow.promise : {};
      },
    });
    await switchTo(A);
    await typeInComposer("first for a");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => sent).toEqual([`${A.agentId}: first for a`]);

    await switchTo(B);
    await typeInComposer("for b");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => sent).toContain(`${B.agentId}: for b`);
    await act(async () => slow.reject(new Error("The host went away")));

    expect(composerText()).toBe("");
    expect(onScreen("composer-error")).toBe(false);
    await switchTo(A);
    await expect.poll(composerText).toBe("first for a");
  });

  it("finishes an upload in the draft it started in", async () => {
    const upload = createDeferred<Awaited<ReturnType<DaemonClient["uploadFile"]>>>();
    await connect({ uploadFile: () => upload.promise });
    await switchTo(A);
    pasteFile(new File(["notes"], "notes.txt", { type: "text/plain" }));
    await expect.poll(() => onScreen("composer-pending-file-attachment")).toBe(true);

    await expect(
      firstFrameOfSwitch(B, () => onScreen("composer-pending-file-attachment")),
    ).resolves.toBe(false);
    await act(async () =>
      upload.resolve({
        requestId: "upload-1",
        error: null,
        file: {
          type: "uploaded_file",
          id: "file-1",
          fileName: "notes.txt",
          mimeType: "text/plain",
          size: 5,
          path: "/uploads/notes.txt",
        },
      }),
    );

    expect(onScreen("composer-file-attachment-pill")).toBe(false);
    await switchTo(A);
    await expect.poll(() => onScreen("composer-file-attachment-pill")).toBe(true);
  });

  it("restores a rewound message to the agent that was rewound", async () => {
    // A wide pane draws the rewind menu as a dropdown; tests draw no bottom sheet.
    await page.viewport(820, 844);
    const rewind = createDeferred<Awaited<ReturnType<DaemonClient["rewindAgent"]>>>();
    const rewound: string[] = [];
    await connect({
      rewindAgent: (agentId) => {
        rewound.push(agentId);
        return rewind.promise;
      },
    });
    const source = testWorkspace(`rewind${workspaceCounter}`);
    seedAgent(source, { capabilities: REWINDABLE });
    seedHistory(B.agentId, 60);
    await switchTo(source);
    await userEvent.hover(page.getByText(`history of ${source.agentId}`));
    await userEvent.click(page.getByTestId("rewind-menu-trigger"));
    await userEvent.click(page.getByTestId("rewind-menu-conversation"));
    await expect.poll(() => rewound).toEqual([source.agentId]);

    await showAgent(B);
    const list = await scrollableTimeline();
    // The timeline holds itself at the end until a reader scrolls up, so turn the wheel first.
    // Stop halfway: reaching the start would load older history and move the reader again.
    list.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    list.scrollTop /= 2;
    list.dispatchEvent(new Event("scroll"));
    // A wide pane focuses the composer it switches to; drop that, so only the rewind could.
    await nextFrames();
    (document.activeElement as HTMLElement | null)?.blur();
    const readingAt = list.scrollTop;
    expect(readingAt).toBeLessThan(list.scrollHeight - list.clientHeight - 200);
    await act(async () =>
      rewind.resolve({ requestId: "rewind", agentId: source.agentId, ok: true, error: null }),
    );
    // The restore reaches the rewound agent's draft while the next agent is still on screen.
    const sourceDraft = buildDraftStoreKey({ serverId: SERVER_ID, agentId: source.agentId });
    await expect
      .poll(() => useDraftStore.getState().getDraftInput(sourceDraft)?.text)
      .toBe(`history of ${source.agentId}`);
    await nextFrames();

    expect(composerText()).toBe("");
    expect(composer().contains(document.activeElement)).toBe(false);
    expect(list.scrollTop).toBe(readingAt);
    await showAgent(source);
    await expect.poll(composerText).toBe(`history of ${source.agentId}`);
  });

  it("closes the model sheet of the agent it leaves", async () => {
    // Tests draw no bottom sheet. A tablet draws the same control as a dialog, in the same pane.
    await page.viewport(820, 844);
    await connect();
    await switchTo(A);
    const trigger = visible("combined-model-selector");
    await userEvent.click(trigger);
    await expect.poll(() => onScreen("agent-controls-model-sheet")).toBe(true);

    await showAgent(B);

    await expect.poll(() => onScreen("agent-controls-model-sheet")).toBe(false);
  });

  it("closes the profile editor of the agent it leaves", async () => {
    await page.viewport(820, 844);
    await connect(daemonWithProfile(), { agentProfiles: true, agentConfigApply: true });
    await switchTo(A);
    await userEvent.click(visible("combined-model-selector"));
    await userEvent.click(visible("agent-controls-model"));
    await expect.poll(() => onScreen("model-edit-profile-claude-claude-opus-4-6")).toBe(true);
    await userEvent.click(visible("model-edit-profile-claude-claude-opus-4-6"));
    await expect.poll(() => onScreen("agent-profile-edit-modal")).toBe(true);

    await showAgent(B);

    await expect.poll(() => onScreen("agent-profile-edit-modal")).toBe(false);
  });

  it("drops the saved-profile toast of the agent it leaves", async () => {
    await page.viewport(820, 844);
    await connect(daemonWithProfile(), { agentProfiles: true, agentConfigApply: true });
    await switchTo(A);
    await userEvent.click(visible("combined-model-selector"));
    await userEvent.click(visible("agent-controls-model"));
    await expect.poll(() => onScreen("model-create-profile-claude-claude-long")).toBe(true);
    await userEvent.click(visible("model-create-profile-claude-claude-long"));
    // Its Edit button would open the editor for the agent the profile was saved from.
    await expect.poll(() => onScreen("model-profile-created-toast")).toBe(true);

    await showAgent(B);

    await expect.poll(() => onScreen("model-profile-created-toast")).toBe(false);
  });

  it("drops a focus request for an agent the composer has left", async () => {
    await page.viewport(820, 844);
    await connect();
    await switchTo(A);
    await userEvent.click(visible("combined-model-selector"));
    await expect.poll(() => onScreen("agent-controls-model-sheet")).toBe(true);
    // A plugin asks for the cursor, which first closes the sheet; the user moves on meanwhile.
    const request = agentComposer(SERVER_ID, A.agentId).focus({ selection: { start: 0, end: 0 } });
    const refused = expect(request).rejects.toThrow("could not take focus");

    await showAgent(B);

    await refused;
  });

  it("shows the whole model name of the next agent", async () => {
    // The phone has room for either name, so a cut one means a width kept from the last agent.
    await connect();
    await switchTo(A);
    const label = () => visible("combined-model-selector-model-label");
    await expect.poll(() => label().textContent).toBe("Opus");
    const longName = testWorkspace(`long${workspaceCounter}`);
    seedAgent(longName, { model: "claude-long" });

    await switchTo(longName);

    await expect.poll(() => label().textContent).toBe("Sonnet 4.6 1M");
    await expect.poll(() => label().scrollWidth - label().clientWidth).toBe(0);
  });

  it("never shows the last agent's missing screen on the next one", async () => {
    await connect({ fetchAgent: async () => null });
    const missing = testWorkspace(`missing${workspaceCounter}`);
    await showAgent(missing);
    await expect.poll(() => onScreen("agent-not-found")).toBe(true);

    await expect(firstFrameOfSwitch(B, () => onScreen("agent-not-found"))).resolves.toBe(false);
  });

  it("cancels the dictation of the agent it leaves", async () => {
    fakeMicrophone();
    const recorder = fakeRecorder();
    const daemon = fakeDictationDaemon();
    await connect(daemon.answers);
    await switchTo(A);
    await userEvent.click(page.getByRole("button", { name: "Start dictation" }));
    await expect.poll(() => daemon.started).toHaveLength(1);

    // The reset runs before the first paint, so look once the switch has flushed.
    await showAgent(B);
    expect(page.getByRole("button", { name: "Cancel dictation" }).query()).toBeNull();

    await expect.poll(() => daemon.cancelled).toEqual(daemon.started);
    // The stream is cancelled, and the recorder's last audio must not open another.
    await recorder.handOver();
    expect(daemon.started).toHaveLength(1);
  });

  it("drops a recording still opening for the agent it leaves", async () => {
    const opened = createDeferred();
    const microphone = fakeMicrophone(opened.promise);
    const daemon = fakeDictationDaemon();
    await connect(daemon.answers);
    await switchTo(A);
    await userEvent.click(page.getByRole("button", { name: "Start dictation" }));
    await microphone.requested;

    await showAgent(B);
    await act(async () => opened.resolve());

    // Startup has run through once it has let go of the microphone it was given.
    await expect.poll(microphone.trackStates).toEqual(["ended"]);

    expect(page.getByRole("button", { name: "Cancel dictation" }).query()).toBeNull();
    expect(daemon.started).toEqual([]);
  });

  it("dictates to the next agent while the last one's transcript is still on its way", async () => {
    fakeMicrophone();
    const daemon = fakeDictationDaemon();
    await connect(daemon.answers);
    await switchTo(A);
    await userEvent.click(page.getByRole("button", { name: "Start dictation" }));
    await expect.poll(() => daemon.chunkStreams, { timeout: 5_000 }).not.toHaveLength(0);
    await userEvent.click(page.getByRole("button", { name: "Insert transcription", exact: true }));
    await expect.poll(() => daemon.finishing).toHaveLength(1);

    await showAgent(B);
    await userEvent.click(page.getByRole("button", { name: "Start dictation" }));

    await expect.element(page.getByRole("button", { name: "Cancel dictation" })).toBeVisible();
  });

  it("keeps a recalled message to the agent it was recalled for", async () => {
    await connect();
    await switchTo(A);
    await userEvent.click(composerTextbox());
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(composerText).toBe(`history of ${A.agentId}`);

    // The same words typed for the next agent are a draft, so ArrowDown must not clear them.
    await switchTo(B);
    await typeInComposer(`history of ${A.agentId}`);
    await userEvent.keyboard("{ArrowDown}");
    expect(composerText()).toBe(`history of ${A.agentId}`);
  });

  it("closes the subagent list of the agent it leaves", async () => {
    await page.viewport(820, 844);
    await connect();
    seedSubagent(A);
    seedSubagent(B);
    await switchTo(A);
    await userEvent.click(page.getByTestId("subagents-track-header"));
    await expect.poll(() => onScreen(`subagents-track-row-child-${A.agentId}`)).toBe(true);

    await showAgent(B);

    await expect.poll(() => onScreen("subagents-track-header")).toBe(true);
    expect(onScreen(`subagents-track-row-child-${A.agentId}`)).toBe(false);
    expect(onScreen(`subagents-track-row-child-${B.agentId}`)).toBe(false);
  });

  it("moves between an archived agent and a live one", async () => {
    await connect();
    const archived = testWorkspace(`archived${workspaceCounter}`);
    seedAgent(archived, { archivedAt: new Date("2026-12-02T00:00:00.000Z") });
    await switchTo(A);
    await typeInComposer("kept for a");

    await switchTo(archived);
    await expect.poll(() => onScreen("agent-archived-callout")).toBe(true);
    expect(onScreen("message-input-root")).toBe(false);

    await switchTo(A);
    expect(onScreen("agent-archived-callout")).toBe(false);
    await expect.poll(composerText).toBe("kept for a");
  });

  it("comes back to an agent through another workspace's terminal", async () => {
    await connect();
    await switchTo(A);
    await typeInComposer("kept for a");

    const terminal = tab("tab-terminal", { kind: "terminal", terminalId: "terminal-1" });
    await show({ in: B, tabs: [terminal], activeTabId: terminal.tabId });
    expect(onScreen("message-input-root")).toBe(false);

    await switchTo(A);
    await expect.poll(composerText).toBe("kept for a");
    await typeInComposer(" still");
    await expect.poll(composerText).toBe("kept for a still");
  });

  it("turns a draft tab into the agent it started, then leaves for another workspace", async () => {
    await connect();
    const draft = tab(`tab-${A.agentId}`, { kind: "draft", draftId: `draft-${A.agentId}` });
    await show({ in: A, tabs: [draft], activeTabId: draft.tabId });
    await expect.poll(() => onScreen("message-input-root")).toBe(true);
    await typeInComposer("a new agent");

    await switchTo(A);
    await expect.poll(composerText).toBe("");

    await switchTo(B);
    await expect.poll(composerText).toBe("");
    await show({ in: A, tabs: [draft], activeTabId: draft.tabId });
    await expect.poll(composerText).toBe("a new agent");
  });
});

function toolbarButton(name: string): HTMLElement {
  const button = composer().querySelector<HTMLElement>(`[aria-label="${name}"]`);
  if (!button) throw new Error(`The composer has no "${name}" button`);
  return button;
}

/** What a finger at the middle of `spot` presses now. */
async function pressAt(spot: DOMRect) {
  const target = document.elementFromPoint(spot.x + spot.width / 2, spot.y + spot.height / 2);
  // The spinner inside a button is an SVG, which has no click() of its own.
  await act(async () => target?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

/** Puts words in the box the way a plugin command or a recalled message does. */
async function setComposerText(text: string) {
  await act(async () => agentComposer(SERVER_ID, A.agentId).setPrompt(text));
  expect(composerText()).toBe(text);
}

/** A host that keeps every message until the test says what became of it. */
function heldSends() {
  const waiting: { text: string; answer: Deferred }[] = [];
  const sendAgentMessage: DaemonClient["sendAgentMessage"] = (_agentId, text) => {
    const answer = createDeferred();
    waiting.push({ text, answer });
    return answer.promise as unknown as ReturnType<DaemonClient["sendAgentMessage"]>;
  };
  async function next() {
    await expect.poll(() => waiting.length).toBeGreaterThan(0);
    return waiting.shift()!;
  }
  return {
    sendAgentMessage,
    waiting,
    async lose() {
      const { text, answer } = await next();
      await act(async () => answer.reject(new Error("The host is offline")));
      return text;
    },
    async take() {
      const { text, answer } = await next();
      await act(async () => answer.resolve());
      return text;
    },
  };
}

function queuedMessage(text: string, seq = 1): PaseoAgentQueueItem {
  return {
    id: `queued-${seq}`,
    seq,
    enqueuedAt: "2026-12-01T00:00:00.000Z",
    text,
    sender: { kind: "user" },
    held: false,
    state: "queued",
  };
}

const RUNNING: Partial<Agent> = {
  status: "running",
  turn: {
    phase: "open",
    turnId: "turn-1",
    startedAt: new Date(),
    cancellationRequestId: null,
  },
};

const NOTES: UploadedFileAttachment = {
  type: "uploaded_file",
  id: "notes",
  fileName: "notes.txt",
  mimeType: "text/plain",
  size: 1,
  path: "/tmp/notes.txt",
};

const draftKeyOfA = () => buildDraftStoreKey({ serverId: SERVER_ID, agentId: A.agentId });
const savedDraft = () => useDraftStore.getState().getDraftInput(draftKeyOfA());

function dropAttachments() {
  const update = (draft: DraftInput) => ({ ...draft, attachments: [] });
  return act(async () =>
    useDraftStore.getState().updateDraftInput({ draftKey: draftKeyOfA(), update }),
  );
}

/** A message with a file that its host would not take, as the to-send list hands it back. */
function failedEntry(text: string): OutboxEntry {
  return {
    id: `entry-${text}`,
    serverId: SERVER_ID,
    agentId: A.agentId,
    text,
    spoken: false,
    attachments: [{ kind: "file", attachment: NOTES }],
    attachmentSubmitFormat: "forge",
    activeTurnBehavior: null,
    uploads: [],
    sendStarted: true,
    since: null,
    createdAt: 0,
    failure: "The host is offline",
  };
}

function photo(index: number): UserComposerAttachment {
  return {
    kind: "image",
    metadata: {
      id: `photo-${index}`,
      mimeType: "image/jpeg",
      storageType: "web-indexeddb",
      storageKey: `photo-${index}`,
      fileName: `photo-${index}.jpg`,
      byteSize: 1,
      createdAt: 0,
    },
  };
}

const typedWords = array(constantFrom("fix", "xin", "chào", "😀", "why?", "x".repeat(60)), {
  minLength: 1,
  maxLength: 6,
}).map((words) => words.join(" "));

test("rule: Retry sends the words that were not sent, however often they failed", async () => {
  const sends = heldSends();
  await connect({ sendAgentMessage: sends.sendAgentMessage });
  await switchTo(A);
  await assertProperty(
    asyncProperty(typedWords, nat(2), async (words, failures) => {
      await setComposerText(words);
      await act(async () => toolbarButton("Send message").click());
      for (let failure = 0; failure <= failures; failure += 1) {
        expect(await sends.lose()).toBe(words);
        await expect.poll(() => onScreen("composer-retry-send")).toBe(true);
        expect(composerText()).toBe(words);
        await act(async () => visible("composer-retry-send").click());
      }
      await expect.poll(() => sends.waiting.length).toBe(1);
      expect(onScreen("composer-error")).toBe(false);
      expect(composerText()).toBe("");
      expect(await sends.take()).toBe(words);
      expect(composerText()).toBe("");
    }),
    { numRuns: 25 },
  );
});

test("rule: the photos on their way are read out politely, and a failure interrupts", async () => {
  await connect({});
  await switchTo(A);
  /** What a screen reader would say of the line over the message box, and whether it cuts in. */
  const spoken = () =>
    [...container.querySelectorAll('[role="alert"], [role="status"]')]
      .filter((line) => line.textContent)
      .map((line) => [line.getAttribute("role"), line.textContent]);
  await assertProperty(
    asyncProperty(integer({ min: 1, max: 6 }), boolean(), async (total, fails) => {
      const photos = Array.from({ length: total }, (_, index) => photo(index));
      for (let sent = 0; sent < total; sent += 1) {
        const uploads = photos.slice(0, sent).map(() => NOTES);
        await act(async () =>
          useOutboxStore.getState().put({
            ...failedEntry("look at these"),
            attachments: photos,
            uploads,
            failure: null,
          }),
        );
        const line = i18n.t("composer.sendingPhotos", { count: total, current: sent + 1 });
        expect(spoken()).toEqual([["status", line]]);
      }
      const entry = failedEntry("look at these");
      await act(async () => {
        if (fails) useOutboxStore.getState().put(entry);
        else useOutboxStore.getState().remove(entry.id);
      });
      expect(spoken()).toEqual(fails ? [["alert", entry.failure]] : []);
      if (fails) await act(async () => visible("composer-error-dismiss").click());
      await setComposerText("");
      await dropAttachments();
    }),
    { numRuns: 25 },
  );
});

test("rule: words that were not sent are back in their chat, with the ones typed since", async () => {
  const sends = heldSends();
  await connect({ sendAgentMessage: sends.sendAgentMessage });
  const other = testWorkspace(`other-${A.agentId}`);
  seedAgent(other, { workspaceId: A.workspace.workspaceId });
  const tabs = [agentTab(A), agentTab(other)];
  const read = {
    "his chat": () => show({ in: A, tabs, activeTabId: tabs[0]!.tabId }),
    "another tab": () => show({ in: A, tabs, activeTabId: tabs[1]!.tabId }),
    "another workspace": () => showAgent(B),
  };
  await assertProperty(
    asyncProperty(
      typedWords,
      option(typedWords, { nil: "" }),
      constantFrom("his chat", "another tab", "another workspace"),
      boolean(),
      async (words, typedSince, place, hasPhoto) => {
        await read["his chat"]();
        await dropAttachments();
        await setComposerText(words);
        // The to-send list has the message with photos; it says when that one failed.
        if (!hasPhoto) await act(async () => toolbarButton("Send message").click());
        await setComposerText(typedSince);
        await read[place]();
        if (hasPhoto) {
          await act(async () => useOutboxStore.getState().put(failedEntry(words)));
        } else {
          await sends.lose();
        }
        await read["his chat"]();

        const all = typedSince ? `${words}\n\n${typedSince}` : words;
        expect(savedDraft()).toEqual({
          text: all,
          attachments: hasPhoto ? [{ kind: "file", attachment: NOTES }] : [],
        });
        expect(composerText().replace(/\s/g, "")).toBe(all.replace(/\s/g, ""));
      },
    ),
    { numRuns: 25 },
  );
});

test("the next message, begun just as the last one comes back, gets a line of its own", async () => {
  const sends = heldSends();
  await connect({ sendAgentMessage: sends.sendAgentMessage });
  await switchTo(A);
  await typeInComposer("clean up the logs");
  await userEvent.keyboard("{Enter}");
  await sends.lose();
  await userEvent.keyboard("and then ship");

  expect(composerTextbox().innerText.split("\n").filter(Boolean)).toEqual([
    "clean up the logs",
    "and then ship",
  ]);
  await userEvent.keyboard("{Enter}");
  expect(await sends.lose()).toBe("clean up the logs\n\nand then ship");
});

test("says which chat a failed message was for when another chat is on screen", async () => {
  const sends = heldSends();
  await connect({ sendAgentMessage: sends.sendAgentMessage });
  await switchTo(A);
  await setComposerText("the build is red");
  await act(async () => toolbarButton("Send message").click());
  await switchTo(B);
  await sends.lose();
  await expect
    .element(page.getByText(`Sending to ${A.agentId} failed.`, { exact: false }))
    .toBeVisible();
});

const PRESSES = {
  tap: (send: HTMLElement) => act(async () => send.click()),
  // A real pointer: its release lands on the button that took the place of Send.
  "long press": (send: HTMLElement) => userEvent.click(send, { delay: 700 }),
};

test("rule: a second tap where Send was does not stop the chat, and a later tap does", async () => {
  const sends = heldSends();
  let takesAtOnce = true;
  let acted = 0;
  const countAct = async () => {
    acted += 1;
  };
  await connect({
    sendAgentMessage: (...send) =>
      takesAtOnce
        ? (Promise.resolve() as unknown as ReturnType<DaemonClient["sendAgentMessage"]>)
        : sends.sendAgentMessage(...send),
    cancelAgent: countAct as unknown as DaemonClient["cancelAgent"],
  });
  fakeVoice.current = { ...IDLE_VOICE, startVoice: countAct };
  onTestFinished(() => {
    fakeVoice.current = null;
  });
  await switchTo(A);
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());

  // What takes the place of Send once the message has left the box.
  const PLACES = {
    Stop: { runs: true, atOnce: true, send: "Send and steer", next: "", label: "Stop agent" },
    // With the next words in the box, Send spins there and stops the chat.
    "Send, still sending": {
      runs: true,
      atOnce: false,
      send: "Send and steer",
      next: "next",
      label: "Interrupt agent",
    },
    "Voice mode": {
      runs: false,
      atOnce: true,
      send: "Send message",
      next: "",
      label: "Enable Voice mode",
    },
  };
  for (const { runs, atOnce, send: sendLabel, next, label } of Object.values(PLACES)) {
    takesAtOnce = atOnce;
    await act(async () => seedAgent(A, runs ? RUNNING : { status: "idle" }));
    for (const press of Object.values(PRESSES)) {
      await assertProperty(
        asyncProperty(typedWords, array(nat(250), { maxLength: 2 }), async (words, gaps) => {
          await setComposerText(words);
          acted = 0;
          const send = toolbarButton(sendLabel);
          const sendAt = send.getBoundingClientRect();
          await press(send);
          expect(composerText()).toBe("");
          if (next) await setComposerText(next);
          const spot = toolbarButton(label).getBoundingClientRect();
          expect(spot.x).toBeCloseTo(sendAt.x, 0);
          for (const gap of gaps) {
            now += gap;
            await pressAt(spot);
          }
          expect(acted).toBe(0);
          now += 600;
          await pressAt(spot);
          expect(acted).toBe(1);
          if (!atOnce) await sends.take();
        }),
        { numRuns: 5 },
      );
    }
  }
}, 60_000);

/** His messages stand behind the queue's pill. */
async function openQueue() {
  await act(async () => visible("composer-queue-pill").click());
}

test("rule: taking a queued message back to edit keeps the words he was typing", async () => {
  await connect({}, { agentMessageQueue: true });
  let queued = queuedMessage("");
  heldQueue.current = {
    getSnapshot: () => ({
      status: "ready",
      held: false,
      heldReason: null,
      items: [queued],
      busy: new Set(),
    }),
    withdraw: async () => ({ withdrawn: true, item: queued }),
  };
  onTestFinished(() => {
    heldQueue.current = null;
  });
  await switchTo(A);
  await assertProperty(
    asyncProperty(
      typedWords,
      option(typedWords, { nil: "" }),
      boolean(),
      async (message, typing, hasFile) => {
        queued = { ...queuedMessage(message), attachments: hasFile ? [NOTES] : [] };
        await setComposerText(typing);
        await dropAttachments();
        await openQueue();
        await act(async () =>
          document.querySelector<HTMLElement>('[data-testid^="composer-queue-edit-"]')!.click(),
        );
        const all = typing ? `${message}\n\n${typing}` : message;
        expect(composerText().replace(/\s/g, "")).toBe(all.replace(/\s/g, ""));
        expect(savedDraft()?.attachments).toEqual(
          hasFile ? [{ kind: "file", attachment: NOTES }] : [],
        );
      },
    ),
    { numRuns: 25 },
  );
});

/** What the host of `A` holds, in the order it sends them, and the calls that change it. */
function hostQueue() {
  let items: PaseoAgentQueueItem[] = [];
  const answers: Partial<DaemonClient> = {
    sendAgentMessage: async (_agentId, text, options) => {
      items = [...items, { ...queuedMessage(text), id: options!.messageId! }];
      return {};
    },
    moveAgentQueueItem: async (_agentId, messageId, toIndex) => {
      const moved = items.find(({ id }) => id === messageId)!;
      items = items.filter((item) => item !== moved);
      items.splice(toIndex, 0, moved);
      return { requestId: "move", agentId: A.agentId, messageId, error: null, done: true };
    },
  };
  /** The composer reads the queue and shows its own changes to it through the synced copy. */
  function serve(client: DaemonClient) {
    const real = client.sync.bind(client) as (resource: unknown, args: unknown) => object;
    const sync = (resource: unknown, args: unknown) => {
      const handle = real(resource, args);
      if (resource !== AgentQueueCollection) return handle;
      const optimistic = () => ({ commit: () => {}, rollback: () => {} });
      return Object.assign(handle, { read: async () => ({ items }), optimistic });
    };
    Object.assign(client, { sync });
  }
  heldQueue.current = {
    getSnapshot: () => ({ status: "ready", held: false, heldReason: null, items, busy: new Set() }),
    withdraw: async (messageId) => {
      const item = items.find(({ id }) => id === messageId)!;
      items = items.filter((other) => other !== item);
      return { withdrawn: true, item };
    },
  };
  onTestFinished(() => {
    heldQueue.current = null;
  });
  return {
    answers,
    serve,
    hold(...texts: string[]) {
      items = texts.map((text, index) => queuedMessage(text, index + 1));
    },
    texts: () => items.map(({ text }) => text),
  };
}

for (const { host, canMove, order } of [
  { host: "goes back to its place", canMove: true, order: ["one", "two, better", "three"] },
  { host: "goes last on an older host", canMove: false, order: ["one", "three", "two, better"] },
]) {
  test(`a queued message he edits ${host}`, async () => {
    const queue = hostQueue();
    await connect(queue.answers, { agentMessageQueue: true, agentQueueControls: canMove });
    queue.serve(useSessionStore.getState().sessions[SERVER_ID]!.client!);
    queue.hold("one", "two", "three");
    seedAgent(A, RUNNING);
    await switchTo(A);
    await openQueue();
    const edits = document.querySelectorAll<HTMLElement>('[data-testid^="composer-queue-edit-"]');
    await act(async () => edits[1]!.click());
    expect(composerText()).toBe("two");
    expect(queue.texts()).toEqual(["one", "three"]);
    await setComposerText("two, better");
    await act(async () => toolbarButton("Queue message").click());
    await expect.poll(queue.texts).toEqual(order);
    await setComposerText("four");
    expect(toolbarButton("Send and steer")).toBeTruthy();
  });
}

test("rule: a file that finishes uploading while he reads another chat is in the chat it was for", async () => {
  let upload = createDeferred<Awaited<ReturnType<DaemonClient["uploadFile"]>>>();
  await connect({ uploadFile: () => upload.promise }, { inlineAttachmentRefs: true });
  let runs = 0;
  await assertProperty(
    asyncProperty(option(typedWords, { nil: "" }), async (words) => {
      runs += 1;
      upload = createDeferred();
      const chat = testWorkspace(`upload${runs}-${A.agentId}`);
      seedAgent(chat);
      await switchTo(chat);
      if (words) await act(async () => agentComposer(SERVER_ID, chat.agentId).setPrompt(words));
      pasteFile(new File(["notes"], "notes.txt", { type: "text/plain" }));
      await expect.poll(() => onScreen("composer-pending-file-attachment")).toBe(true);
      await switchTo(B);
      await act(async () =>
        upload.resolve({
          requestId: "upload-1",
          error: null,
          file: {
            type: "uploaded_file",
            id: `file-${runs}`,
            fileName: "notes.txt",
            mimeType: "text/plain",
            size: 5,
            path: "/uploads/notes.txt",
          },
        }),
      );
      expect(composerText()).toBe("");
      await switchTo(chat);
      await expect.poll(() => onScreen("composer-file-attachment-pill")).toBe(true);
      const saved = useDraftStore
        .getState()
        .getDraftInput(buildDraftStoreKey({ serverId: SERVER_ID, agentId: chat.agentId }));
      expect(saved?.text).toBe([words, "[File #1]"].filter(Boolean).join("\n\n"));
      expect(composerText()).toContain("File #1");
    }),
    { numRuns: 15 },
  );
});

const waitingRequests = array(
  record({
    isHis: boolean(),
    kind: constantFrom<AgentPermissionRequest["kind"]>("tool", "plan", "mode", "question"),
  }),
  { maxLength: 3 },
);

test("rule: before a message turns down a waiting request, the message box says so", async () => {
  await connect();
  await switchTo(A);
  await assertProperty(
    asyncProperty(waitingRequests, option(typedWords, { nil: "" }), async (requests, words) => {
      const waiting = requests.map(({ isHis, kind }, index) => ({
        key: `request-${index}`,
        agentId: isHis ? A.agentId : B.agentId,
        request: { id: `request-${index}`, provider: "claude", name: "Bash", kind },
      }));
      const byKey = new Map(waiting.map((entry) => [entry.key, entry]));
      await act(async () => useSessionStore.getState().setPendingPermissions(SERVER_ID, byKey));
      await setComposerText(words);
      const isTurnedDown = requests.some(({ isHis, kind }) => isHis && kind !== "question");
      await expect
        .poll(() => onScreen("composer-permission-note"))
        .toBe(isTurnedDown && words !== "");
    }),
    { numRuns: 25 },
  );
});

/** What can stand above a message box. The first two are known when the chat opens. */
interface Above {
  question: boolean;
  tasks: boolean;
  /** Only the host knows these two, and it answers after the chat is drawn. */
  drafts: boolean;
  queue: number;
  /** The host sends the queue only when he says so. */
  held?: boolean;
}

/** Lines above the message box as the host knows them, sent when the test lets it answer. */
function lateHost() {
  const above = new Map<string, Above>();
  let waiting: Array<() => void> = [];
  const queueOf = (agentId: string) =>
    Array.from({ length: above.get(agentId)?.queue ?? 0 }, (_, index) =>
      queuedMessage(`job ${index + 1}`, index + 1),
    );
  const draftsOf = (agentId: string) =>
    above.get(agentId)?.drafts
      ? [{ id: "earlier", createdAt: 1, preview: "an earlier thought", attachmentCount: 0 }]
      : [];
  const observeAgentDraft = (agentId: string) => ({
    subscribe: (handlers: { snapshot: (response: unknown) => void }) => {
      let isOpen = true;
      waiting.push(() => {
        if (isOpen) handlers.snapshot({ state: { draft: null, history: draftsOf(agentId) } });
      });
      return () => {
        isOpen = false;
      };
    },
    release: async () => {},
  });
  const nothing = { status: "loading", data: null, hasOlder: false, loadingOlder: false };
  const sync = (resource: unknown, { agentId }: { agentId: string }) => {
    let snapshot: object = { ...nothing, error: null, pending: new Set() };
    return {
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        waiting.push(() => {
          const items = resource === AgentQueueCollection ? queueOf(agentId) : [];
          const held = above.get(agentId)?.held ?? false;
          const data = { items, byId: new Map(), meta: { held } };
          snapshot = { ...snapshot, status: "ready", data };
          listener();
        });
        return () => {};
      },
    };
  };
  const features = {
    agentMessageQueue: true,
    agentQueueControls: true,
    agentDraftSync: true,
    providersSnapshot: true,
  };
  const info = { status: "server_info", serverId: SERVER_ID, version: "0.23.0", features };
  const answers = { observeAgentDraft, sync, getLastServerInfoMessage: () => info };
  return {
    above,
    features,
    // Only the calls a chat makes for what stands above its message box.
    answers: answers as unknown as Partial<DaemonClient>,
    answer() {
      const answersNow = waiting;
      waiting = [];
      for (const send of answersNow) send();
    },
  };
}

const OPEN_QUESTION = {
  id: "question",
  label: "Q7",
  title: "Which one?",
  body: "",
  pick: null,
  askedAt: "2026-12-01T00:00:00.000Z",
};

function seedChat(chat: TestWorkspace, { question, tasks, queue }: Above) {
  seedAgent(chat, {
    ...(question ? { openQuestions: [OPEN_QUESTION] } : {}),
    ...(queue > 0 ? { status: "running" as const } : {}),
  });
  seedHistory(chat.agentId, 30);
  const list = [
    { text: "one", completed: false },
    { text: "two", completed: true },
  ];
  useSessionStore.setState((state) => {
    const session = state.sessions[SERVER_ID]!;
    const agentTasks = new Map(session.agentTasks).set(chat.agentId, tasks ? list : []);
    return { sessions: { ...state.sessions, [SERVER_ID]: { ...session, agentTasks } } };
  });
}

function setHostInfo(serverInfo: DaemonServerInfo | null) {
  useSessionStore.setState((state) => {
    const session = state.sessions[SERVER_ID]!;
    return { sessions: { ...state.sessions, [SERVER_ID]: { ...session, serverInfo } } };
  });
}

/** Lets `count` frames reach the screen and says after each paint where the chat ends. */
async function paintedEnds(agentId: string, count: number): Promise<number[]> {
  const ends: number[] = [];
  const painted = new MessageChannel();
  painted.port1.start();
  for (let frame = 0; frame < count; frame += 1) {
    await new Promise<void>((done) => {
      painted.port1.addEventListener("message", () => done(), { once: true });
      requestAnimationFrame(() => painted.port2.postMessage(0));
    });
    const last = page.getByText(`history of ${agentId}`, { exact: true }).query();
    if (last?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      ends.push(Math.round(last.getBoundingClientRect().bottom));
    }
  }
  painted.port1.close();
  return ends;
}

/** Opens a chat as the app does, so frames get painted between its steps. */
async function filmOpening(chat: TestWorkspace, answer: () => void): Promise<number[]> {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  try {
    renderShown(onlyTabOf(chat));
    const before = await paintedEnds(chat.agentId, 5);
    answer();
    return [...before, ...(await paintedEnds(chat.agentId, 4))];
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  }
}

const aboveChats = array(
  record({
    question: boolean(),
    tasks: boolean(),
    drafts: boolean(),
    queue: constantFrom(0, 0, 1, 3),
  }),
  { minLength: 0, maxLength: 3 },
);
const NOTHING_ABOVE: Above = { question: false, tasks: false, drafts: false, queue: 0 };
const ONLY_DRAFTS: Above = { ...NOTHING_ABOVE, drafts: true };

test("rule: a chat he opens is painted once, with its end in its final place", async () => {
  const host = lateHost();
  await connect(host.answers, host.features);
  // The queue's store asks the app's own runtime for its host.
  const { client } = useSessionStore.getState().sessions[SERVER_ID]!;
  const asked = vi.spyOn(getHostRuntimeStore(), "getClient").mockReturnValue(client);
  onTestFinished(() => asked.mockRestore());
  const known = useSessionStore.getState().sessions[SERVER_ID]!.serverInfo;
  let runs = 0;
  await assertProperty(
    asyncProperty(
      aboveChats,
      array(record({ index: nat({ max: 4 }), isHostKnown: boolean() }), {
        minLength: 1,
        maxLength: 4,
      }),
      constantFrom(390, 1180),
      async (chats, visits, width) => {
        runs += 1;
        await page.viewport(width, 844);
        container.style.width = `${width}px`;
        const opened = [NOTHING_ABOVE, ONLY_DRAFTS, ...chats].map((above, index) => {
          const chat = testWorkspace(`still${runs}-${index}-${A.agentId}`);
          host.above.set(chat.agentId, above);
          seedChat(chat, above);
          return { chat, above };
        });
        for (const { chat, above } of opened) {
          const ends = await filmOpening(chat, host.answer);
          // A queue he has never seen on this device may still move the chat, once.
          const isKnown = above.queue === 0;
          if (isKnown) expect({ above, ends: new Set(ends).size }).toEqual({ above, ends: 1 });
          expect(onScreen("draft-history-trigger")).toBe(above.drafts);
        }
        for (const visit of visits) {
          const { chat, above } = opened[visit.index % opened.length]!;
          // Right after a start the app knows its saved chats, and not yet what the host can do.
          if (!visit.isHostKnown) setHostInfo(null);
          const ends = await filmOpening(chat, () => {
            // The rows of his last visit are there before the host says a word.
            expect(onScreen("draft-history-trigger")).toBe(above.drafts);
            expect(onScreen("composer-queue-pill")).toBe(above.queue > 0);
            setHostInfo(known);
            host.answer();
          });
          expect({ above, ends: new Set(ends).size }).toEqual({ above, ends: 1 });
          expect(onScreen("draft-history-trigger")).toBe(above.drafts);
          expect(onScreen("composer-queue-pill")).toBe(above.queue > 0);
        }
      },
    ),
    { numRuns: 16 },
  );
}, 120_000);

test.each([390, 1180])(
  "stands a late old drafts button under the last words, where he can press it, at %i wide",
  async (width) => {
    const host = lateHost();
    await connect(host.answers, host.features);
    await page.viewport(width, 844);
    container.style.width = `${width}px`;
    host.above.set(A.agentId, ONLY_DRAFTS);
    seedChat(A, NOTHING_ABOVE);
    const ends = await filmOpening(A, host.answer);
    expect(new Set(ends).size).toBe(1);
    const button = visible("draft-history-trigger");
    const { left, top, width: wide, height } = button.getBoundingClientRect();
    expect(top).toBeGreaterThanOrEqual(ends[0]!);
    expect(top + height).toBeLessThanOrEqual(
      visible("message-input-root").getBoundingClientRect().top,
    );
    const sentAt = page.getByText("Dec 1, 2026").elements().at(-1)!.getBoundingClientRect();
    expect(left + wide <= sentAt.left || top >= sentAt.bottom).toBe(true);
    const pressed = document.elementFromPoint(left + wide / 2, top + height / 2);
    expect(button.contains(pressed)).toBe(true);

    await filmOpening(B, host.answer);
    const [atNextVisit] = await filmOpening(A, host.answer);
    // From then on a phone's line has room of its own; the wide row floats and takes none.
    const room = ends[0]! - atNextVisit!;
    if (width === 390) expect(room).toBeGreaterThanOrEqual(32);
    else expect(room).toBe(0);
  },
);

/** Opens a chat with two queued messages, then another chat. */
async function leaveQueue(status: "idle" | "running", held: boolean) {
  const host = lateHost();
  await connect(host.answers, host.features);
  const { client } = useSessionStore.getState().sessions[SERVER_ID]!;
  const asked = vi.spyOn(getHostRuntimeStore(), "getClient").mockReturnValue(client);
  onTestFinished(() => asked.mockRestore());
  host.above.set(A.agentId, { ...NOTHING_ABOVE, queue: 2, held });
  seedAgent(A, { status });
  await filmOpening(A, host.answer);
  expect(onScreen("composer-queue-pill")).toBe(true);
  await filmOpening(B, host.answer);
  return host;
}

test("shows a queue on hold again at once, still on hold", async () => {
  const host = await leaveQueue("idle", true);
  await filmOpening(A, () => {
    expect(onScreen("composer-queue-pill")).toBe(true);
    expect(visible("composer-queue-pill").textContent).toBe("Paused · 2");
    host.answer();
  });
});

test("does not bring back the rows an agent has sent and finished since", async () => {
  const host = await leaveQueue("running", false);
  host.above.set(A.agentId, NOTHING_ABOVE);
  seedAgent(A, { status: "idle" });
  await filmOpening(A, () => {
    expect(onScreen("composer-queue-pill")).toBe(false);
    host.answer();
  });
});

test("takes the rows of his last visit away when the host has sent them since", async () => {
  const host = await leaveQueue("running", false);
  host.above.set(A.agentId, NOTHING_ABOVE);
  await filmOpening(A, () => {
    expect(onScreen("composer-queue-pill")).toBe(true);
    host.answer();
  });
  expect(onScreen("composer-queue-pill")).toBe(false);
});

test("leaves the Copy button of the last answer its press room beside a late old drafts button", async () => {
  const host = lateHost();
  await connect(host.answers, host.features);
  await page.viewport(390, 844);
  container.style.width = "390px";
  host.above.set(A.agentId, ONLY_DRAFTS);
  seedChat(A, NOTHING_ABOVE);
  seedHistory(A.agentId, 30, {
    kind: "assistant_message",
    id: "answer",
    text: `history of ${A.agentId}`,
    timestamp: new Date("2026-12-01T00:00:00.000Z"),
  });
  await filmOpening(A, host.answer);
  expect(onScreen("draft-history-trigger")).toBe(true);
  const copy = page.getByRole("button", { name: "Copy turn" }).elements().at(-1)!;
  const { left, bottom, width } = copy.getBoundingClientRect();
  // Its room reaches 13 down. The old drafts button may reach up into none of it.
  const underCopy = document.elementFromPoint(left + width / 2, bottom + 12.5);
  expect(copy.contains(underCopy)).toBe(true);
  const button = visible("draft-history-trigger");
  const { top, left: start, width: wide } = button.getBoundingClientRect();
  expect(button.contains(document.elementFromPoint(start + wide / 2, top - 2))).toBe(false);
});

test("says why an old draft does not come back while the host is away", async () => {
  await page.viewport(1180, 844);
  await connect();
  setHostInfo(null);
  const drafts = [{ id: "earlier", createdAt: 1, preview: "a thought", attachmentCount: 0 }];
  useLastSeenStore.getState().save(lastSeenKey(SERVER_ID, A.agentId), { drafts });
  await show(onlyTabOf(A));
  await userEvent.click(visible("draft-history-trigger"));
  await expect.poll(() => onScreen("draft-history-item-0")).toBe(true);
  await userEvent.click(visible("draft-history-item-0"));
  await expect.poll(() => onScreen("app-toast-message")).toBe(true);
  expect(visible("app-toast-message").textContent).toBe("Host is not connected");
});

test("keeps the line's room on the phone while the host has not sent what stood in it", async () => {
  await connect();
  seedHistory(A.agentId, 30);
  seedHistory(B.agentId, 30);
  const { save } = useLastSeenStore.getState();
  save(lastSeenKey(SERVER_ID, A.agentId), { line: true });
  const lineTakesRoom = () =>
    getComputedStyle(visible("composer-status-line")).position !== "absolute";
  await expect(firstFrameOfSwitch(A, lineTakesRoom)).resolves.toBe(true);
  await expect(firstFrameOfSwitch(B, lineTakesRoom)).resolves.toBe(false);
});

test("a tap that lands on Stop just after the queue's list went does not stop the chat", async () => {
  const queue = hostQueue();
  let stops = 0;
  const cancelAgent = (async () => {
    stops += 1;
  }) as unknown as DaemonClient["cancelAgent"];
  await connect(
    { ...queue.answers, cancelAgent },
    { agentMessageQueue: true, agentQueueControls: true },
  );
  queue.hold("one");
  seedAgent(A, RUNNING);
  await switchTo(A);
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  await openQueue();
  expect(document.querySelector('[data-testid="composer-queue-panel"]')).not.toBeNull();
  queue.hold();
  // Any change of the host's features makes the pill read this test's queue again.
  await act(async () => {
    const store = useSessionStore.getState();
    const info = store.sessions[SERVER_ID]!.serverInfo!;
    const features = { ...info.features, agentQueueControls: false };
    store.updateSessionServerInfo(SERVER_ID, { ...info, features });
  });
  expect(document.querySelector('[data-testid="composer-queue-panel"]')).toBeNull();
  const stop = toolbarButton("Stop agent");
  now += 300;
  await act(async () => stop.click());
  expect(stops).toBe(0);
  now += 300;
  await act(async () => stop.click());
  expect(stops).toBe(1);
});
