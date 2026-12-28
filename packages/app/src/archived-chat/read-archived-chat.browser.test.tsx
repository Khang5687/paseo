import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { PortalHost, PortalProvider } from "@gorhom/portal";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  option,
  record,
  string,
} from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { openChatFind } from "@/agent-stream/chat-find/request";
import type { ArchivedWorkspace } from "@/archived-workspaces";
import { availableCommandCenterTabs } from "@/command-center/tabs";
import { CommandCenterProvider } from "@/command-center/provider";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreActionsProvider } from "@/core-actions";
import { DragProvider } from "@/dnd";
import { i18n } from "@/i18n/i18next";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import { ensurePanelsRegistered } from "@/panels/register-panels";
import { HostRuntimeStoreProvider, type HostRuntimeStore } from "@/runtime/host-runtime";
import { coverWorkspace, WorkspaceGate, type WorkspaceGateState } from "@/screens/workspace/gate";
import type { GatedWorkspaceRouteState } from "@/screens/workspace/workspace-route-state";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { createTestIdleAgent } from "@/test/agent";
import {
  connectHostRuntime,
  createConnectedHostClient,
  createHostConnection,
} from "@/test/connected-host";
import { PENDING_VIEWED_TIMELINE } from "@/test/viewed-timeline";
import { WorkspaceProvider } from "@/workspace/context";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { rememberListBehind } from "./list-behind";
import { chooseArchivedChat } from "./which-chat";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
ensurePanelsRegistered();

const SERVER_ID = "srv-archived";
const GESTURE_ROOT_STYLE = { flex: 1, display: "flex" } as const;
const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
/** Requests that change something on the host. Reading a chat may send none of them. */
const CHANGES_THE_HOST =
  /^(send|restore|unarchive|refresh|resume|reload|archive|update|set(?!Reconnect)|clear|cancel|stop|interrupt|delete|create|respond|rewind|fork|steer|queue|mark|rename)/;

let container: HTMLDivElement;
let root: Root;
let runtimeStore: HostRuntimeStore;
let queryClient: QueryClient;
let unarchives: number;
let requests: string[];
let fetchAgent: () => Promise<null>;
let workspaceCounter = 0;

const REPLY = "Read [the first](./one.md) and [the second](./two.md).\n\n```sh\nls\n```";
/** What a live chat offers on its messages. */
const ACTS_ON_THE_CHAT = /^(Rewind|Fork|Run|Send|Stop|Cancel|Retry|Allow|Deny)\b/;

/** What the host holds of one archived workspace, and how he came to it. */
interface Archived {
  chats: number;
  /** The chat a link, a search result or a row named; null opens the workspace itself. */
  named: number | null;
  /** The host does not mark every chat of an archived workspace as archived. */
  marksChats: boolean;
  status: Agent["status"];
  asksPermission: boolean;
  /** Nothing was said in it. */
  empty: boolean;
  back: "unarchive" | "restore" | "failed" | "folder gone";
}

const PLAIN: Archived = {
  chats: 1,
  named: 0,
  marksChats: true,
  status: "idle",
  asksPermission: false,
  empty: false,
  back: "unarchive",
};

const archivedWorkspace = record({
  chats: integer({ min: 1, max: 4 }),
  named: option(nat(3), { nil: null }),
  marksChats: boolean(),
  status: constantFrom<Agent["status"]>("idle", "running", "closed", "error"),
  asksPermission: boolean(),
  empty: boolean(),
  back: constantFrom<Archived["back"]>("unarchive", "restore", "failed", "folder gone"),
});

it("rule: an archived chat he opens shows its messages and no message box, and looking changes nothing", async () => {
  await connect();
  await assertProperty(
    asyncProperty(archivedWorkspace, async (archived) => {
      const { workspace, agentIds, expected } = seed(archived);
      requests = [];
      await show(workspace, gateFor(workspace, agentIds, archived));

      await expect.poll(() => onScreen(`agent-chat-${expected}`)).toBe(true);
      await expect
        .poll(() => document.body.innerText)
        .toContain(archived.empty ? "This chat has no saved messages." : `history of ${expected}`);
      for (const other of agentIds.filter((id) => id !== expected)) {
        expect(document.body.innerText).not.toContain(`history of ${other}`);
      }
      expectArchivedLine(archived);
      const chat = visible(`agent-chat-${expected}`);
      const line = visible("agent-archived-callout");
      expect(
        buttonsIn(chat)
          .filter((button) => !line.contains(button) && ACTS_ON_THE_CHAT.test(nameOf(button)))
          .map(nameOf),
      ).toEqual([]);
      expect(onScreen("message-input-root")).toBe(false);
      expect(document.querySelectorAll('[role="textbox"], textarea').length).toBe(0);
      expect(document.body.innerText).not.toContain("Run ls");
      expect(requests.filter((name) => CHANGES_THE_HOST.test(name))).toEqual([]);
      expect(unarchives).toBe(0);
    }),
    { numRuns: 30 },
  );
});

it("rule: an archived chat the host cannot show says so, and still offers Unarchive, once", async () => {
  await connect();
  await assertProperty(
    asyncProperty(
      archivedWorkspace,
      constantFrom("not-found" as const, "load-error" as const, "loading" as const),
      async (archived, answer) => {
        const { workspace, agentIds, expected } = seed(archived);
        forgetAgents(agentIds);
        fetchAgent = async () => {
          if (answer === "load-error") throw new Error("The session file is gone.");
          return answer === "loading" ? new Promise<never>(noop) : null;
        };
        await show(workspace, gateFor(workspace, agentIds, archived));

        await expect.poll(() => onScreen(`agent-${answer}`)).toBe(true);
        expect(onScreen(`agent-chat-${expected}`)).toBe(false);
        expectArchivedLine(archived);
        expect(onScreen("message-input-root")).toBe(false);
      },
    ),
    { numRuns: 30 },
  );
});

it("rule: Back from an archived chat shows the list he picked it from, on its tab and with his words", async () => {
  await connect();
  await assertProperty(
    asyncProperty(
      option(record({ tab: constantFrom(...availableCommandCenterTabs()), query: string() }), {
        nil: null,
      }),
      async (list) => {
        useKeyboardShortcutsStore.getState().setCommandCenterOpen(false);
        const { workspace, agentIds } = seed(PLAIN);
        if (list) rememberListBehind(workspace, list);
        await show(workspace, gateFor(workspace, agentIds, PLAIN));
        await expect.poll(() => onScreen("workspace-archived-name")).toBe(true);
        expect(onScreen("header-back-button")).toBe(list !== null);
        if (!list) return;

        await act(async () => visible("header-back-button").click());
        expect(useKeyboardShortcutsStore.getState()).toMatchObject({
          commandCenterOpen: true,
          commandCenterTab: list.tab,
          commandCenterInitialQuery: list.query,
        });
        // The list lies over the chat now; closing it shows the chat, with its menu again.
        await act(async () => useKeyboardShortcutsStore.getState().setCommandCenterOpen(false));
        expect(onScreen("header-back-button")).toBe(false);
      },
    ),
    { numRuns: 12 },
  );
});

it("the ⋯ of an archived chat offers what reads it and its other chats, nothing that acts on it", async () => {
  // Wide, where the menu is a popover and not a sheet that slides in.
  await page.viewport(1180, 820);
  await connect();
  const archived: Archived = { ...PLAIN, chats: 3, named: 1 };
  const { workspace, agentIds } = seed(archived);
  await show(workspace, gateFor(workspace, agentIds, archived));
  await act(async () => visible("workspace-header-menu-trigger").click());
  await expect.poll(() => onScreen("workspace-header-copy-agent-id")).toBe(true);
  const menu = visible("workspace-header-menu");
  const rows = [...menu.querySelectorAll('[data-testid^="workspace-header-"]')].map((node) =>
    node.getAttribute("data-testid"),
  );
  expect(rows).toEqual([
    "workspace-header-group-chat",
    "workspace-header-find",
    "workspace-header-own-messages",
    "workspace-header-copy-agent-id",
    `workspace-header-other-chat-${agentIds[0]}`,
    `workspace-header-other-chat-${agentIds[2]}`,
  ]);
});

it("a list he picked another chat from gives this one no Back, nor does a list he left behind", async () => {
  await connect();
  const list = { tab: "archived" as const, query: "parser" };
  const other = seed(PLAIN);
  const { workspace, agentIds } = seed(PLAIN);
  const gate = gateFor(workspace, agentIds, PLAIN);
  rememberListBehind(other.workspace, list);
  await show(workspace, gate);
  await expect.poll(() => onScreen("workspace-archived-name")).toBe(true);
  expect(onScreen("header-back-button")).toBe(false);

  await act(async () => rememberListBehind(workspace, list));
  expect(onScreen("header-back-button")).toBe(true);
  await show(workspace, gate, { isFocused: false });
  await show(workspace, gate);
  expect(onScreen("header-back-button")).toBe(false);
});

it("Back closes the file on top and shows the one under it; another chat has none open", async () => {
  await connect();
  const two = { ...PLAIN, chats: 2 };
  const { workspace, agentIds, expected } = seed(two);
  await show(workspace, gateFor(workspace, agentIds, two));
  await expect.poll(() => linkTo("the second")).toBeTruthy();
  const filesNamed = () =>
    ["one.md", "two.md"].filter((name) => document.body.innerText.includes(name));
  await act(async () => linkTo("the first")!.click());
  await expect.poll(filesNamed).toEqual(["one.md"]);
  await act(async () => linkTo("the second")!.click());
  await expect.poll(filesNamed).toEqual(["two.md"]);
  await act(async () => visible("header-back-button").click());
  await expect.poll(filesNamed).toEqual(["one.md"]);

  await show(workspace, gateFor(workspace, agentIds, { ...two, named: 1 }));
  await expect.poll(() => onScreen(`agent-chat-${agentIds[1]}`)).toBe(true);
  expect(onScreen(`agent-chat-${expected}`)).toBe(false);
  expect(onScreen("archived-chat-file")).toBe(false);
});

it("Unarchive asks once, says so, and comes back on the chat he was reading", async () => {
  await connect();
  const archived: Archived = { ...PLAIN, chats: 2, named: null };
  const { workspace, agentIds, expected } = seed(archived);
  const gate = gateFor(workspace, agentIds, archived);
  await show(workspace, gate);
  await expect.poll(() => onScreen(`agent-chat-${expected}`)).toBe(true);
  await act(async () => visible("workspace-recovery-action").click());
  expect(unarchives).toBe(1);
  expect(useWorkspaceLayoutStore.getState().pendingOpenByWorkspace[workspace.key]?.target).toEqual({
    kind: "agent",
    agentId: expected,
  });

  // The host answers: it lists the workspace as archived no more, and the cover is still up.
  const { cover } = gate;
  if (cover?.kind !== "archived") throw new Error("The workspace is not archived");
  await show(workspace, {
    ...gate,
    cover: { ...cover, recovery: { ...cover.recovery, phase: "unarchiving" } },
    archivedChat: { kind: "none" },
  });
  expect(onScreen(`agent-chat-${expected}`)).toBe(true);
  expect(onScreen("agent-unarchiving-callout")).toBe(true);
  expect(unarchives).toBe(1);
});

it("find opens in an archived chat", async () => {
  await connect();
  const { workspace, agentIds, expected } = seed(PLAIN);
  await show(workspace, gateFor(workspace, agentIds, PLAIN));
  await expect.poll(() => onScreen(`agent-chat-${expected}`)).toBe(true);
  await act(async () => openChatFind({ serverId: SERVER_ID, agentId: expected }));
  await expect.element(page.getByRole("textbox", { name: "Find in this chat" })).toBeVisible();
});

it("a chat that failed to load is asked for once more when the host comes back, and shows", async () => {
  const connection = await connect();
  const { workspace, agentIds, expected } = seed(PLAIN);
  const held = useSessionStore.getState().sessions[SERVER_ID]!.agents;
  forgetAgents(agentIds);
  let asked = 0;
  fetchAgent = async () => {
    asked += 1;
    throw new Error("The host is busy.");
  };
  await show(workspace, gateFor(workspace, agentIds, PLAIN));
  await expect.poll(() => onScreen("agent-load-error")).toBe(true);

  await act(async () => connection.disconnect());
  expect(onScreen("agent-load-error")).toBe(true);
  expect(asked).toBe(1);

  fetchAgent = async () => {
    asked += 1;
    useSessionStore.getState().setAgents(SERVER_ID, held);
    return null;
  };
  await act(async () => connection.reconnect());
  await expect.poll(() => onScreen(`agent-chat-${expected}`)).toBe(true);
  expect(onScreen("agent-load-error")).toBe(false);
  expect(asked).toBe(2);
});

function seed(archived: Archived) {
  workspaceCounter += 1;
  const workspace = workspaceRef(SERVER_ID, `ws-${workspaceCounter}`);
  const agentIds = Array.from(
    { length: archived.chats },
    (_, index) => `agent-${workspaceCounter}-${index}`,
  );
  const store = useSessionStore.getState();
  const agents = new Map(store.sessions[SERVER_ID]?.agents);
  for (const id of agentIds) {
    const agent = createTestIdleAgent({
      serverId: SERVER_ID,
      id,
      workspaceId: workspace.workspaceId,
      title: id,
    });
    agents.set(id, {
      ...agent,
      status: archived.status,
      archivedAt: archived.marksChats ? new Date("2026-12-02T00:00:00.000Z") : null,
      capabilities: {
        ...agent.capabilities,
        supportsRewindConversation: true,
        supportsRewindFiles: true,
      },
    });
  }
  store.setAgents(SERVER_ID, agents);
  for (const id of agentIds) {
    store.applyAgentTimelineResponseState(SERVER_ID, id, {
      items: archived.empty
        ? []
        : [
            {
              kind: "user_message",
              id: `message-${id}`,
              messageId: `message-${id}`,
              text: `history of ${id}`,
              timestamp: new Date("2026-12-01T00:00:00.000Z"),
            },
            {
              kind: "assistant_message",
              id: `reply-${id}`,
              messageId: `reply-${id}`,
              text: REPLY,
              timestamp: new Date("2026-12-01T00:00:01.000Z"),
            },
          ],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
  }
  const expected = agentIds[(archived.named ?? 0) % archived.chats]!;
  const ask = {
    key: expected,
    agentId: expected,
    request: {
      id: `ask-${expected}`,
      provider: "claude",
      name: "Bash",
      kind: "tool" as const,
      title: "Run ls",
    },
  };
  store.setPendingPermissions(SERVER_ID, new Map(archived.asksPermission ? [[expected, ask]] : []));
  return { workspace, agentIds, expected };
}

/** The host lists the chats of the workspace, and the app holds nothing else of them. */
function forgetAgents(agentIds: string[]) {
  const store = useSessionStore.getState();
  const agents = new Map(store.sessions[SERVER_ID]?.agents);
  for (const id of agentIds) agents.delete(id);
  store.setAgents(SERVER_ID, agents);
}

/** The gate as the workspace screen describes it, for a workspace the host holds archived. */
function gateFor(
  workspace: WorkspaceRef,
  agentIds: string[],
  archived: Archived,
): WorkspaceGateState {
  const held: ArchivedWorkspace = {
    key: workspace.key,
    serverId: SERVER_ID,
    workspaceId: workspace.workspaceId,
    name: "Fix the parser",
    projectName: "paseo",
    projectKey: "project",
    branch: "fix-the-parser",
    archivedAt: new Date("2026-12-02T00:00:00.000Z"),
    agents: agentIds.map((id) => ({ id, title: id, provider: "claude" })),
  };
  const pendingOpenTarget: WorkspaceTabTarget | null =
    archived.named === null
      ? null
      : { kind: "agent", agentId: agentIds[archived.named % agentIds.length]! };
  const cover = coverWorkspace({
    routeState: routeState(workspace, archived),
    isHoldingHandoff: false,
  });
  return {
    ...cover,
    archivedChat: chooseArchivedChat({
      cover: cover.cover,
      pendingOpenTarget,
      archive: { workspace: held, pending: false, failed: false },
    }),
    isPaneRouteFocused: true,
    paneFocusSuspended: false,
    visibleAgentIds: [],
    actions: {
      onRetryHost: noop,
      onManageHost: noop,
      onDismissMissingWorkspace: noop,
      onUnarchiveWorkspace: () => {
        unarchives += 1;
      },
      onRetryRecoveryInspection: noop,
    },
  };
}

function noop() {}

function routeState(workspace: WorkspaceRef, { back }: Archived): GatedWorkspaceRouteState {
  if (back === "folder gone") {
    return {
      kind: "recoveryUnavailable",
      hostName: "Local",
      reason: "workspace_directory_missing",
      message: "The archived workspace directory no longer exists and cannot be recreated.",
    };
  }
  return {
    kind: "archived",
    hostName: "Local",
    recovery: {
      kind: "recoverable",
      phase: back === "failed" ? "failed" : "ready",
      error: back === "failed" ? "The host said no." : null,
      recovery: {
        kind: "recoverable",
        workspaceId: workspace.workspaceId,
        workspaceName: "Fix the parser",
        action: back === "restore" ? "restore" : "unarchive",
        branch: "fix-the-parser",
      },
    },
  };
}

function AppServices({ children }: { children: React.ReactNode }) {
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

function OverlayHosts({ children }: { children: React.ReactNode }) {
  return (
    <CoreActionsProvider>
      <ToastProvider>
        <PortalProvider>
          <DragProvider>
            <BottomSheetModalProvider>
              {children}
              <PortalHost name="modal" />
            </BottomSheetModalProvider>
          </DragProvider>
        </PortalProvider>
      </ToastProvider>
    </CoreActionsProvider>
  );
}

async function show(
  workspace: WorkspaceRef,
  gate: WorkspaceGateState,
  { isFocused } = { isFocused: true },
) {
  await act(async () => {
    root.render(
      <AppServices>
        <OverlayHosts>
          <KeyboardShiftProvider>
            <ViewportProvider>
              <CommandCenterProvider>
                <WorkspaceProvider workspace={workspace}>
                  <WorkspaceGate gate={gate} isFocused={isFocused} switchDestination={null}>
                    {null}
                  </WorkspaceGate>
                </WorkspaceProvider>
              </CommandCenterProvider>
            </ViewportProvider>
          </KeyboardShiftProvider>
        </OverlayHosts>
      </AppServices>,
    );
  });
}

/** The one archived line: what it says, and its button when the workspace can come back. */
function expectArchivedLine({ back }: Archived) {
  const names = {
    unarchive: ["Unarchive"],
    restore: ["Unarchive"],
    failed: ["Retry"],
    "folder gone": [],
  };
  const line = visible("agent-archived-callout");
  expect(buttonsIn(line).map(nameOf)).toEqual(names[back]);
  expect(line.innerText).toContain("This agent is archived");
  expect(line.innerText.includes("fix-the-parser")).toBe(back === "restore");
  expect(line.innerText.includes("Its folder is gone, so you can only read it.")).toBe(
    back === "folder gone",
  );
  expect(document.body.innerText.includes("The host said no.")).toBe(back === "failed");
}

function buttonsIn(element: HTMLElement): HTMLElement[] {
  return [...element.querySelectorAll<HTMLElement>('button, [role="button"]')];
}

function nameOf(element: HTMLElement): string {
  return (element.getAttribute("aria-label") ?? element.innerText).trim();
}

function linkTo(name: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>('[role="link"], a')].find(
    (link) => link.innerText === name && link.checkVisibility(),
  );
}

function onScreen(testId: string): boolean {
  return [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)].some((node) =>
    node.checkVisibility(),
  );
}

function visible(testId: string): HTMLElement {
  const nodes = [...document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)];
  const shown = nodes.filter((node) => node.checkVisibility());
  if (shown.length !== 1) throw new Error(`Expected one visible ${testId}, found ${shown.length}`);
  return shown[0]!;
}

/** Notes every request the app makes of the host. */
function recordRequests(client: DaemonClient): DaemonClient {
  return new Proxy(client, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== "function" || typeof name !== "string") return value;
      return (...args: unknown[]) => {
        requests.push(name);
        return Reflect.apply(value, target, args);
      };
    },
  });
}

async function connect() {
  const connection = createHostConnection();
  const features = {
    agentTimelinePromptIndex: true,
    sideTopics: true,
    hiddenChats: true,
  };
  const client = recordRequests(
    createConnectedHostClient({
      serverId: SERVER_ID,
      features,
      connection,
      answers: { fetchAgent: () => fetchAgent() },
    }),
  );
  runtimeStore = await connectHostRuntime({ serverId: SERVER_ID, client });
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client, 1);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "devbox",
    version: "0.23.0",
    features,
  });
  store.setViewedTimelineSync(SERVER_ID, {
    ...PENDING_VIEWED_TIMELINE,
    getAgentTimelineStatus: () => "ready",
  });
  return connection;
}

beforeEach(async () => {
  await page.viewport(390, 844);
  unarchives = 0;
  requests = [];
  fetchAgent = async () => null;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  container.style.cssText = "position:relative;width:390px;height:800px;display:flex";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  runtimeStore.syncHosts([]);
  useSessionStore.getState().clearSession(SERVER_ID);
});
