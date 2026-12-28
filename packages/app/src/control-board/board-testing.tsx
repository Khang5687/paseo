import { QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { render, waitFor } from "@testing-library/react";
import type { ContextType, ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { Dimensions, View } from "react-native";
import { UnistylesRuntime } from "react-native-unistyles";
import { SafeAreaInsetsContext, type EdgeInsets } from "react-native-safe-area-context";
import { makeMutable } from "react-native-reanimated";
import { page } from "vitest/browser";
import { constantFrom, oneof, string, type Arbitrary } from "fast-check";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { applyAppearance, resolveDotColorTokens } from "@/appearance/apply";
import { CommandCenterProvider } from "@/command-center/provider";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { queryClient } from "@/data/query-client";
import { DragProvider } from "@/dnd";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_APP_SETTINGS } from "@/hooks/use-settings/storage";
import { i18n } from "@/i18n/i18next";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { TestNavigationRouter } from "@/navigation/route-location/testing";
import { useQuestionAnswerStore } from "@/questions/answer-store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import {
  useSessionStore,
  type Agent,
  type DaemonServerInfo,
  type WorkspaceDescriptor,
} from "@/stores/session-store";
import type { DotColorName } from "@/styles/theme";
import { createConnectedHostClient } from "@/test/connected-host";
import { markHostListLoaded } from "@/test/seed-hosts";
import { seedSessionHostClient, seedSessionWorkspaces } from "@/test/seed-session";
import type { PendingPermission } from "@/types/shared";
import { BoardScreen } from "./board-screen";
import { openFocusedChat, resetBoardPlace, setQuestionUp } from "./place-store";
import { useBoardReplies } from "./reply-store";

// The whole control board in a browser test, on chats of the test's own making. The street is off:
// it is a web page of its own.

export const BOARD_HOST = "board-host";

export interface TestChat {
  id: string;
  title: string;
  project?: string;
  /** `ready` and `failed` chats are unread. */
  state: "waiting" | "working" | "ready" | "failed";
  questions?: readonly Partial<AgentOpenQuestion>[];
  permissions?: readonly PendingPermission["request"][];
  todos?: readonly AgentOwnerTodo[];
  /** The last reply of a finished chat, or why a failed one failed. */
  said?: string;
  /** Its host is archiving it. */
  archiving?: boolean;
  /** Its agent now, when that is not the first one (/clear); null when it has none (/exit). */
  agent?: string | null;
  /** The agents it had before that one, which the app still holds. */
  before?: readonly EarlierAgent[];
}

interface EarlierAgent {
  id: string;
  archived: boolean;
  /** `opened`: the app holds it because its chat was opened, not from the host's list. */
  from: "list" | "opened";
}

const LONG_WORDS =
  "Chọn cách nào cho màn hình khóa trên iPad: giữ hai cột như bây giờ hay chuyển sang một cột? ";

/** Words as chats have them: none, few, many, other alphabets, lines of their own. */
export function anyWords(): Arbitrary<string> {
  return oneof(
    constantFrom("", "ok", "?", "Q2", "👩‍👩‍👧 🎹", "one\ntwo\n\nthree", "a".repeat(70)),
    constantFrom(LONG_WORDS, LONG_WORDS.repeat(3), LONG_WORDS.repeat(9)),
    string({ maxLength: 40 }),
  );
}

function toQuestion(question: Partial<AgentOpenQuestion>, index: number): AgentOpenQuestion {
  const label = `Q${index + 1}`;
  return Object.assign(
    {
      id: label,
      label,
      title: "Which one?",
      body: "",
      pick: "yes",
      askedAt: new Date(SINCE).toISOString(),
    },
    question,
  );
}

const STATUS = {
  waiting: "needs_input",
  working: "running",
  ready: "attention",
  failed: "failed",
} as const satisfies Record<TestChat["state"], WorkspaceDescriptor["status"]>;

const SINCE = Date.parse("2026-12-01T09:00:00Z");

/** The agent of a chat, as the store and the answers name it. */
export function agentOf(chatId: string): string {
  return `agent-${chatId}`;
}

function toWorkspace(chat: TestChat): WorkspaceDescriptor {
  const project = chat.project ?? "paseo";
  return {
    id: chat.id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: project,
    projectDisplayName: project,
    projectRootPath: `/repo/${project}`,
    workspaceDirectory: `/repo/${project}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: chat.title,
    title: chat.title,
    status: STATUS[chat.state],
    statusEnteredAt: new Date(SINCE),
    archivingAt: chat.archiving ? new Date(SINCE).toISOString() : null,
    diffStat: null,
    scripts: [],
    background: false,
  };
}

const AGENT_STATUS = {
  waiting: "idle",
  working: "running",
  ready: "idle",
  failed: "error",
} as const;
const ATTENTION = { waiting: null, working: null, ready: "finished", failed: "error" } as const;

function toAgent(chat: TestChat): Agent {
  const at = new Date(SINCE);
  const unread = chat.state === "ready" || chat.state === "failed";
  return {
    serverId: BOARD_HOST,
    id: chat.agent ?? agentOf(chat.id),
    provider: "claude",
    status: AGENT_STATUS[chat.state],
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: null,
    lastActivityAt: at,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    lastError: chat.state === "failed" ? (chat.said ?? null) : null,
    requiresAttention: unread,
    attentionReason: ATTENTION[chat.state],
    attentionTimestamp: unread ? at : null,
    title: chat.title,
    cwd: "/repo",
    workspaceId: chat.id,
    model: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    openQuestions: (chat.questions ?? []).map(toQuestion),
    ownerTodos: [...(chat.todos ?? [])],
  };
}

export function showChats(chats: readonly TestChat[]): void {
  const store = useSessionStore.getState();
  seedSessionWorkspaces(BOARD_HOST, new Map(chats.map((chat) => [chat.id, toWorkspace(chat)])));
  const agents = chats.filter((chat) => chat.agent !== null).map(toAgent);
  const before = chats.flatMap((chat) =>
    (chat.before ?? []).map(({ id, archived, from }) => ({
      from,
      agent: {
        ...toAgent({ ...chat, agent: id, state: "working" }),
        archivedAt: archived ? new Date(SINCE) : null,
      },
    })),
  );
  const held = (from: EarlierAgent["from"]) =>
    before.filter((entry) => entry.from === from).map(({ agent }) => agent);
  const byId = (list: readonly Agent[]) => new Map(list.map((agent) => [agent.id, agent]));
  store.setAgents(BOARD_HOST, byId([...agents, ...held("list")]));
  store.setAgentDetails(BOARD_HOST, byId(held("opened")));
  store.setHasHydratedAgents(BOARD_HOST, true);
  store.setPendingPermissions(
    BOARD_HOST,
    new Map(
      chats.flatMap((chat) =>
        (chat.permissions ?? []).map((request) => {
          const agentId = agentOf(chat.id);
          const key = `${agentId}:${request.id}`;
          return [key, { key, agentId, request }] as const;
        }),
      ),
    ),
  );
  for (const chat of chats) {
    if (chat.state !== "ready") continue;
    const agentId = chat.agent ?? agentOf(chat.id);
    queryClient.setQueryData(["board-last-reply", BOARD_HOST, agentId, SINCE], chat.said);
  }
}

const NO_TOASTS = { show: () => () => {}, copied: () => {}, error: () => {} };

export interface MountedBoard {
  /** The height the keyboard takes from the window's foot, over the safe area. */
  setKeyboard: (height: number) => void;
  resize: (window: { width: number; height: number }) => Promise<void>;
  /** Settings > Appearance > Interface size, 10 to 21; the board opens anew with it. */
  setTextSize: (size: number) => Promise<void>;
  /** The Asks you colour of Settings, as a light or a dark theme has it; the board opens anew. */
  setAskingColor: (color: DotColorName, scheme: "light" | "dark") => Promise<void>;
  unmount: () => void;
}

/** The size the app starts with. */
export const TEXT_SIZE = DEFAULT_APP_SETTINGS.uiBaseFontSize;

function applyLook(look: Partial<Parameters<typeof applyAppearance>[0]>): void {
  applyAppearance({
    ...DEFAULT_APP_SETTINGS,
    contentMaxWidth: undefined,
    moreLineSpace: false,
    biggerButtons: false,
    ...look,
  });
}

/** What a board of the last test left behind. */
export function clearBoard(): void {
  resetBoardPlace();
  useBoardReplies.setState({ replies: {}, gone: new Set(), replying: new Set() });
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
}

const FEATURES = { ownerTodos: true, ownerTodoCommands: true, ownerTodoSkip: true };

/** An online host that holds nothing itself. */
async function connectHost(): Promise<void> {
  markHostListLoaded();
  if (getHostRuntimeStore().getClient(BOARD_HOST)) return;
  await seedSessionHostClient(
    BOARD_HOST,
    createConnectedHostClient({ serverId: BOARD_HOST, features: FEATURES }),
  );
  useSessionStore.getState().updateSessionServerInfo(BOARD_HOST, {
    serverId: BOARD_HOST,
    hostname: BOARD_HOST,
    version: "1.0.0",
    features: FEATURES,
  } as DaemonServerInfo);
}

const FILL = { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0 };
const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const BOARD = <BoardScreen />;

function stayOnBoard(): void {}

function AppAround({ insets, children }: { insets: EdgeInsets; children: ReactNode }) {
  return (
    <TestNavigationRouter initialPathname="/" onCommitActiveWorkspace={stayOnBoard}>
      <SafeAreaInsetsContext.Provider value={insets}>
        <ViewportProvider>
          <I18nextProvider i18n={i18n}>
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
          </I18nextProvider>
        </ViewportProvider>
      </SafeAreaInsetsContext.Provider>
    </TestNavigationRouter>
  );
}

function ScreenAround({
  keyboard,
  children,
}: {
  keyboard: ContextType<typeof KeyboardShiftContext>;
  children: ReactNode;
}) {
  return (
    <CoreRegistriesProvider>
      <PortalProvider>
        <ToastApiProvider api={NO_TOASTS}>
          <DragProvider>
            <CommandCenterProvider>
              <KeyboardShiftContext.Provider value={keyboard}>
                <View style={FILL}>{children}</View>
              </KeyboardShiftContext.Provider>
            </CommandCenterProvider>
          </DragProvider>
        </ToastApiProvider>
      </PortalProvider>
    </CoreRegistriesProvider>
  );
}

function keyboardAway(bottomInset: number) {
  return {
    shift: makeMutable(0),
    rawHeight: makeMutable(0),
    layoutShift: makeMutable(0),
    isMoving: makeMutable(false),
    bottomInset: makeMutable(bottomInset),
  };
}

export async function mountBoard({
  window,
  insets = NO_INSETS,
  around = (board) => board,
}: {
  window: { width: number; height: number };
  insets?: EdgeInsets;
  around?: (board: ReactNode) => ReactNode;
}): Promise<MountedBoard> {
  queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
    ...DEFAULT_APP_SETTINGS,
    controlBoard: { ...DEFAULT_APP_SETTINGS.controlBoard, graphics: "off", sound: false },
  });
  applyLook({});
  await connectHost();
  const keyboard = keyboardAway(insets.bottom);
  const resize = async (size: { width: number; height: number }) => {
    await page.viewport(size.width, size.height);
    await waitFor(() => {
      const { width, height } = Dimensions.get("window");
      if (width !== size.width || height !== size.height) throw new Error("Not resized yet");
    });
  };
  await resize(window);
  let opened = 0;
  const newBoard = () => (
    <AppAround insets={insets}>
      <ScreenAround key={(opened += 1)} keyboard={keyboard}>
        {around(BOARD)}
      </ScreenAround>
    </AppAround>
  );
  const mounted = render(newBoard());
  // The host's own lists replace every chat, so they must be here before a test shows its chats.
  await waitFor(() => {
    const session = useSessionStore.getState().sessions[BOARD_HOST];
    if (!session?.hasHydratedWorkspaces || !session.hasHydratedAgents) {
      throw new Error("The host's lists are not here yet");
    }
  });
  const openAnew = async () => {
    // The host's own empty lists come in again.
    showChats([{ id: "old", title: "Old", state: "working" }]);
    mounted.rerender(newBoard());
    await waitFor(() => {
      const session = useSessionStore.getState().sessions[BOARD_HOST];
      if (session?.workspaces.size !== 0) throw new Error("The board is not open yet");
    });
  };
  return {
    setKeyboard: (height) => {
      keyboard.shift.value = height;
      keyboard.rawHeight.value = height > 0 ? height + insets.bottom : 0;
      keyboard.layoutShift.value = height;
    },
    resize,
    setTextSize: async (size) => {
      applyLook({ uiBaseFontSize: size });
      await openAnew();
    },
    setAskingColor: async (asksYou, scheme) => {
      const dotColors = { ...DEFAULT_APP_SETTINGS.dotColors, asksYou };
      UnistylesRuntime.updateTheme("light", (theme) =>
        theme.colorScheme === "light"
          ? {
              ...theme,
              colors: { ...theme.colors, ...resolveDotColorTokens(dotColors, scheme) },
            }
          : theme,
      );
      await openAnew();
    },
    unmount: mounted.unmount,
  };
}

/** Opens a waiting chat beside its question; on a phone held upright the question lies over it. */
export function openBeside(chat: TestChat): void {
  openFocusedChat({
    key: `${BOARD_HOST}:${chat.id}`,
    serverId: BOARD_HOST,
    workspaceId: chat.id,
    agentId: agentOf(chat.id),
    projectId: null,
    projectName: null,
    title: chat.title,
  });
  setQuestionUp(true);
}

export const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Waits until a part of the board has not moved for a few frames, and says where it is. */
export async function settledRect(part: Element): Promise<DOMRect> {
  let last = "";
  let still = 0;
  for (let frame = 0; still < 5; frame += 1) {
    await nextFrame();
    const now = JSON.stringify(part.getBoundingClientRect());
    if (frame > 600) throw new Error(`It never stops moving: ${last}, then ${now}`);
    still = now === last ? still + 1 : 0;
    last = now;
  }
  return part.getBoundingClientRect();
}

/** Whether a finger on the middle or any corner of a part hits it, and nothing over it. */
export function isBare(part: Element): boolean {
  const { left, top, right, bottom } = part.getBoundingClientRect();
  const points = [
    [left + 8, top + 8],
    [right - 8, top + 8],
    [left + 1, (top + bottom) / 2],
    [(left + right) / 2, (top + bottom) / 2],
    [right - 1, (top + bottom) / 2],
    [left + 8, bottom - 8],
    [right - 8, bottom - 8],
  ] as const;
  return points.every(([x, y]) => part.contains(document.elementFromPoint(x, y)));
}
