import { beforeEach, describe, expect, it } from "vitest";
import type { KeyboardShortcutContext, KeyboardShortcutInput } from "@/keyboard";
import type { ShortcutOverrides } from "@/keyboard/shortcut-override-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import type { SidebarShortcutWorkspaceTarget } from "@/utils/sidebar-shortcuts";
import type { WaitingBoxAddress } from "@/waiting-focus";
import { rememberStop, type WaitingStop } from "@/waiting-focus/stops";
import { createAppShellRuns, type AppShell } from "./app-shell-runs";
import { createCoreRegistries } from "./provider";

const SIDEBAR_TARGETS = [
  { serverId: "srv", workspaceId: "ws-1" },
  { serverId: "srv", workspaceId: "ws-2" },
  { serverId: "srv", workspaceId: "ws-3" },
  { serverId: "srv", workspaceId: "ws-4" },
  { serverId: "srv", workspaceId: "ws-5" },
] as const;

const STATUS_VISUAL_TARGETS = [
  { serverId: "srv", workspaceId: "needs-input" },
  { serverId: "srv", workspaceId: "running-new" },
  { serverId: "srv", workspaceId: "running-old" },
  { serverId: "srv", workspaceId: "done" },
] as const;

interface ShellState {
  pathname?: string;
  isMobile?: boolean;
  agentListOverlays?: boolean;
  selectedWorkspace?: SidebarShortcutWorkspaceTarget | null;
  sidebarTargets?: readonly SidebarShortcutWorkspaceTarget[];
  hasLastWorkspace?: boolean;
  switcherTakesStep?: boolean;
  projectPickerHost?: boolean;
  /** The chats each waiting workspace wants him in, by workspace. */
  waitingStops?: Record<string, WaitingStop[]>;
  /** The chat he looks at when the test starts. */
  agentOnScreen?: string;
  /** Native: a box never has the keyboard. */
  isNative?: boolean;
  overrides?: ShortcutOverrides;
}

/** The core registries with the app shell's runs behind them, recording what the shell did. */
function createShell(state: ShellState = {}) {
  const did: unknown[] = [];
  let focusedBox: WaitingBoxAddress | null = null;
  let agentOnScreen = state.agentOnScreen;
  useKeyboardShortcutsStore.setState({
    sidebarShortcutWorkspaceTargets: [...(state.sidebarTargets ?? SIDEBAR_TARGETS)],
  });
  const shell: AppShell = {
    pathname: () => state.pathname ?? "/h/srv/workspace/ws-2",
    isMobile: () => state.isMobile ?? false,
    agentListOverlays: () => state.agentListOverlays ?? false,
    router: {
      push: (route) => did.push(["router-push", route]),
      replace: (route) => did.push(["router-replace", route]),
      back: () => did.push(["router-back"]),
    },
    selectedWorkspace: () => state.selectedWorkspace ?? null,
    navigateToWorkspace: (target) => {
      agentOnScreen = target.target?.kind === "agent" ? target.target.agentId : undefined;
      did.push(["navigate-workspace", target]);
    },
    findWaitingStops: (target) => state.waitingStops?.[target.workspaceId] ?? [],
    agentIdsOnScreen: () => (agentOnScreen ? [agentOnScreen] : []),
    boxesTakeKeyboard: !state.isNative,
    isWaitingBoxHere: (box) => box.agentId === agentOnScreen,
    isInWaitingBox: (box) => !state.isNative && box === focusedBox,
    focusWaitingBox: (box) => {
      focusedBox = box;
      did.push(["focus-box", box]);
    },
    forgetWaitingBox: () => {
      focusedBox = null;
    },
    navigateToLastWorkspace: () => {
      did.push(["navigate-last-workspace"]);
      return state.hasLastWorkspace ?? true;
    },
    cycleWorkspaceSwitcher: (delta) => {
      did.push(["workspace-switcher-cycle", delta]);
      return state.switcherTakesStep ?? true;
    },
    openProjectPicker: () => did.push(["open-project-picker"]),
    toggleAgentList: () => did.push(["toggle-agent-list"]),
    showSidebarProject: (projectViewKey) => did.push(["show-sidebar-project", projectViewKey]),
    cycleTheme: () => did.push(["cycle-theme"]),
    dispatch: (actionId) => core.actions.dispatch(actionId),
  };
  const core = createCoreRegistries(createAppShellRuns(shell));
  core.keybindings.setOverrides(state.overrides ?? {});
  if (state.projectPickerHost) {
    core.actions.registerHandler("paseo/workspace.project.pick", () => {
      did.push(["project-pick"]);
    });
  }
  return {
    actions: core.actions,
    did,
    focusedBox: () => focusedBox,
    press: (event: Partial<KeyboardShortcutInput>) => pressKey(core, event),
  };
}

const NON_MAC_DESKTOP: KeyboardShortcutContext = {
  isMac: false,
  usesDesktopBindings: true,
  focusScope: "other",
  commandCenterOpen: false,
};

function pressKey(
  core: ReturnType<typeof createCoreRegistries>,
  event: Partial<KeyboardShortcutInput>,
) {
  return core.keybindings.dispatchKeyDown(
    {
      key: "",
      code: "",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      ...event,
    },
    NON_MAC_DESKTOP,
  );
}

beforeEach(() => {
  useKeyboardShortcutsStore.setState({
    commandCenterOpen: false,
    shortcutsDialogOpen: false,
    sidebarShortcutWorkspaceTargets: [],
    sidebarShortcutProjects: [],
    waitingWorkspaces: [],
  });
  rememberStop(null);
});

describe("workspace.navigate.index", () => {
  it("navigates to the sidebar target at index-1", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 4 })).toBe(true);
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-4" }]]);
  });

  it("declines when the target index is out of range", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 99 })).toBe(false);
    expect(did).toEqual([]);
  });

  // Settings saved a captured digit literally before number groups were
  // captured as `Digit`; those overrides still jump to the pressed number.
  it.each([
    { saved: "Ctrl+3", keys: [{ key: "3", code: "Digit3", ctrlKey: true }] },
    {
      saved: "Ctrl+G 3",
      keys: [
        { key: "g", code: "KeyG", ctrlKey: true },
        { key: "3", code: "Digit3" },
      ],
    },
  ])("jumps to the pressed number with a saved literal override $saved", ({ saved, keys }) => {
    const { press, did } = createShell({
      overrides: { "workspace-navigate-index-ctrl-alt-digit-non-mac": saved },
    });
    for (const key of keys) press(key);
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-3" }]]);
  });

  it("declines when no index arrives", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/workspace.navigate.index")).toBe(false);
    expect(did).toEqual([]);
  });

  it("declines when there are no sidebar targets", () => {
    const { actions, did } = createShell({ sidebarTargets: [] });
    expect(actions.dispatch("paseo/workspace.navigate.index", { index: 1 })).toBe(false);
    expect(did).toEqual([]);
  });
});

describe("sidebar.project.navigate.index", () => {
  beforeEach(() => {
    useKeyboardShortcutsStore.setState({
      sidebarShortcutProjects: [
        { projectViewKey: "proj-a", lastChat: null },
        { projectViewKey: "proj-b", lastChat: { serverId: "srv", workspaceId: "ws-4" } },
        { projectViewKey: "proj-c", lastChat: null },
      ],
    });
  });

  it("shows the project at that strip position and reopens its last chat", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/sidebar.project.navigate.index", { index: 2 })).toBe(true);
    expect(did).toEqual([
      ["show-sidebar-project", "proj-b"],
      ["navigate-workspace", { serverId: "srv", workspaceId: "ws-4" }],
    ]);
  });

  it("only changes the list where the list lies over the chat", () => {
    const { actions, did } = createShell({ agentListOverlays: true });
    expect(actions.dispatch("paseo/sidebar.project.navigate.index", { index: 2 })).toBe(true);
    expect(did).toEqual([["show-sidebar-project", "proj-b"]]);
  });

  it("only changes the list when the project has no remembered chat", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/sidebar.project.navigate.index", { index: 1 })).toBe(true);
    expect(did).toEqual([["show-sidebar-project", "proj-a"]]);
  });

  it("declines past the last project in the strip", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/sidebar.project.navigate.index", { index: 4 })).toBe(false);
    expect(did).toEqual([]);
  });

  it("runs on Ctrl+digit, and the sidebar row jump moves to Ctrl+Alt+digit", () => {
    const { press, did } = createShell();
    press({ key: "2", code: "Digit2", ctrlKey: true });
    press({ key: "3", code: "Digit3", ctrlKey: true, altKey: true });
    expect(did).toEqual([
      ["show-sidebar-project", "proj-b"],
      ["navigate-workspace", { serverId: "srv", workspaceId: "ws-4" }],
      ["navigate-workspace", { serverId: "srv", workspaceId: "ws-3" }],
    ]);
  });

  it("leaves an AltGr character to the text field", () => {
    const { press, did } = createShell();
    press({ key: "{", code: "Digit7", ctrlKey: true, altKey: true });
    expect(did).toEqual([]);
  });
});

describe("workspace.waiting.next", () => {
  const waitingWorkspaces = [
    { serverId: "srv", workspaceId: "ws-5" },
    { serverId: "other", workspaceId: "ws-9" },
  ];

  it("opens the longest-waiting workspace when the open one is not waiting", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/workspace.waiting.next")).toBe(true);
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-5" }]]);
  });

  it("moves past the open waiting workspace to the next one, in any project", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const { actions, did } = createShell({ pathname: "/h/srv/workspace/ws-5" });
    expect(actions.dispatch("paseo/workspace.waiting.next")).toBe(true);
    expect(did).toEqual([["navigate-workspace", { serverId: "other", workspaceId: "ws-9" }]]);
  });

  const permission = { serverId: "srv", agentId: "agent-5", kind: "permission" } as const;
  const questions = { serverId: "other", agentId: "agent-9", kind: "questions" } as const;
  const at = (box: WaitingBoxAddress): WaitingStop => ({ agentId: box.agentId, box });
  const command = (agentId: string): WaitingStop => ({ agentId, box: null });
  const waitingStops = { "ws-5": [at(permission)], "ws-9": [at(questions)] };
  const openAt = (workspaceId: string, serverId: string, agentId: string, latest: boolean) => [
    "navigate-workspace",
    { serverId, workspaceId, target: { kind: "agent", agentId }, latest },
  ];

  it("opens the chat that asks, with the keyboard in its box", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const { actions, did } = createShell({ waitingStops });
    expect(actions.dispatch("paseo/workspace.waiting.next")).toBe(true);
    expect(did).toEqual([openAt("ws-5", "srv", "agent-5", true), ["focus-box", permission]]);
  });

  /** Presses the key so many times; the chats it went to. */
  function pressNext(state: ShellState, times: number) {
    const shell = createShell({ pathname: "/h/srv/workspace/ws-5", ...state });
    for (let press = 0; press < times; press += 1) {
      shell.actions.dispatch("paseo/workspace.waiting.next");
    }
    const visited = shell.did.flatMap((step) => {
      const [what, input] = step as [string, NavigateToWorkspaceInput];
      return what === "navigate-workspace" && input.target?.kind === "agent"
        ? [input.target.agentId]
        : [];
    });
    return { visited, focusedBox: shell.focusedBox() };
  }

  it("goes to a command in another chat of the open workspace, then to the next workspace", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const stops = { "ws-5": [command("runs-c1")], "ws-9": [at(questions)] };
    const { visited } = pressNext({ waitingStops: stops, agentOnScreen: "done" }, 2);
    expect(visited).toEqual(["runs-c1", "agent-9"]);
  });

  it("goes through boxes and commands of the open workspace, wherever he starts", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const stops = { ...waitingStops, "ws-5": [at(permission), command("c1"), command("c2")] };
    const from = (agentOnScreen: string) =>
      pressNext({ waitingStops: stops, agentOnScreen }, 4).visited;
    expect(from("agent-5")).toEqual(["agent-5", "c1", "c2", "agent-9"]);
    rememberStop(null);
    // He opened this one himself, so the question he may not have seen still comes first.
    expect(from("c1")).toEqual(["agent-5", "c1", "c2", "agent-9"]);
  });

  it("goes round among the commands when no other workspace waits", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces: waitingWorkspaces.slice(0, 1) });
    const both = { "ws-5": [command("c1"), command("c2")] };
    expect(pressNext({ waitingStops: both, agentOnScreen: "c1" }, 3).visited).toEqual([
      "c2",
      "c1",
      "c2",
    ]);
  });

  it("goes on from chat to chat where no box takes the keyboard", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const both = { ...permission, kind: "questions" } as const;
    const stops = { ...waitingStops, "ws-5": [at(permission), at(both), command("c1")] };
    expect(pressNext({ waitingStops: stops, isNative: true }, 3).visited).toEqual([
      "agent-5",
      "c1",
      "agent-9",
    ]);
  });

  it("stays put at the only command that waits", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces: waitingWorkspaces.slice(0, 1) });
    const { actions, did } = createShell({
      pathname: "/h/srv/workspace/ws-5",
      waitingStops: { "ws-5": [command("c1")] },
      agentOnScreen: "c1",
    });
    expect(actions.dispatch("paseo/workspace.waiting.next")).toBe(false);
    expect(did).toEqual([]);
  });

  it("gives up on the first box when a second press goes to a chat without one", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const stops = { "ws-5": [at(permission)], "ws-9": [command("c1")] };
    const { visited, focusedBox } = pressNext(
      { pathname: "/h/srv/workspace/ws-2", waitingStops: stops },
      1,
    );
    expect([visited, focusedBox]).toEqual([["agent-5"], permission]);
    expect(pressNext({ waitingStops: stops, agentOnScreen: "agent-5" }, 2)).toEqual({
      visited: ["agent-5", "c1"],
      focusedBox: null,
    });
  });

  it("gives up on the box when he jumps to a workspace by its number", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const { actions, focusedBox } = createShell({ waitingStops });
    actions.dispatch("paseo/workspace.waiting.next");
    expect(focusedBox()).toBe(permission);
    actions.dispatch("paseo/workspace.navigate.index", { index: 1 });
    expect(focusedBox()).toBeNull();
  });

  it("goes to the open chat's own box first, then to the next chat", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces });
    const { actions, did } = createShell({ pathname: "/h/srv/workspace/ws-5", waitingStops });
    actions.dispatch("paseo/workspace.waiting.next");
    expect(did).toEqual([openAt("ws-5", "srv", "agent-5", true), ["focus-box", permission]]);
    actions.dispatch("paseo/workspace.waiting.next");
    expect(did.slice(2)).toEqual([
      openAt("ws-9", "other", "agent-9", false),
      ["focus-box", questions],
    ]);
  });

  it("starts at the chat he looks at, then the others in its workspace, then round again", () => {
    useKeyboardShortcutsStore.setState({ waitingWorkspaces: waitingWorkspaces.slice(0, 1) });
    const second = { serverId: "srv", agentId: "agent-6", kind: "permission" } as const;
    const third = { serverId: "srv", agentId: "agent-7", kind: "questions" } as const;
    const { actions, did } = createShell({
      pathname: "/h/srv/workspace/ws-5",
      waitingStops: { "ws-5": [at(permission), at(second), at(third)] },
      agentOnScreen: "agent-6",
    });
    for (let press = 0; press < 4; press += 1) actions.dispatch("paseo/workspace.waiting.next");
    expect(did.filter((step) => Array.isArray(step) && step[0] === "focus-box")).toEqual(
      [second, third, permission, second].map((box) => ["focus-box", box]),
    );
  });

  it("declines when nothing else is waiting", () => {
    useKeyboardShortcutsStore.setState({
      waitingWorkspaces: [{ serverId: "srv", workspaceId: "ws-2" }],
    });
    const { actions, did } = createShell();
    expect(actions.dispatch("paseo/workspace.waiting.next")).toBe(false);
    expect(did).toEqual([]);
  });
});

describe("workspace.next and workspace.previous", () => {
  function step(actionId: "paseo/workspace.next" | "paseo/workspace.previous", state: ShellState) {
    const { actions, did } = createShell(state);
    const handled = actions.dispatch(actionId);
    return { handled, did };
  }

  it("uses the retained navigation workspace selection over a stale pathname", () => {
    const { did } = step("paseo/workspace.next", {
      pathname: "/h/srv/workspace/ws-2",
      selectedWorkspace: { serverId: "srv", workspaceId: "ws-4" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-5" }]]);
  });

  it("moves from status row 2 to row 3 using status visual target order", () => {
    const { did } = step("paseo/workspace.next", {
      pathname: "/h/srv/workspace/ui-expose-archive-worktrees-on-merge",
      sidebarTargets: STATUS_VISUAL_TARGETS,
      selectedWorkspace: { serverId: "srv", workspaceId: "running-new" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "running-old" }]]);
  });

  it("moves backward from status row 2 to row 1 using status visual target order", () => {
    const { did } = step("paseo/workspace.previous", {
      pathname: "/h/srv/workspace/ui-expose-archive-worktrees-on-merge",
      sidebarTargets: STATUS_VISUAL_TARGETS,
      selectedWorkspace: { serverId: "srv", workspaceId: "running-new" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "needs-input" }]]);
  });

  it("moves backward from status row 3 to row 2 using status visual target order", () => {
    const { did } = step("paseo/workspace.previous", {
      pathname: "/h/srv/workspace/running-old",
      sidebarTargets: STATUS_VISUAL_TARGETS,
      selectedWorkspace: { serverId: "srv", workspaceId: "running-old" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "running-new" }]]);
  });

  it("falls back to the pathname workspace when no retained selection exists", () => {
    const { did } = step("paseo/workspace.previous", { pathname: "/h/srv/workspace/ws-3" });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-2" }]]);
  });

  it("wraps from the last target forward to the first", () => {
    const { did } = step("paseo/workspace.next", {
      selectedWorkspace: { serverId: "srv", workspaceId: "ws-5" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-1" }]]);
  });

  it("declines when there are no sidebar targets", () => {
    const { handled, did } = step("paseo/workspace.next", { sidebarTargets: [] });
    expect(handled).toBe(false);
    expect(did).toEqual([]);
  });

  it("falls back to the first target when the current workspace is not in the sidebar", () => {
    const { did } = step("paseo/workspace.next", {
      pathname: "/settings/general",
      selectedWorkspace: { serverId: "other", workspaceId: "ws-x" },
    });
    expect(did).toEqual([["navigate-workspace", { serverId: "srv", workspaceId: "ws-1" }]]);
  });
});

describe("settings.toggle", () => {
  it("pushes to the settings root when not currently in settings", () => {
    const { actions, did } = createShell({ pathname: "/h/srv/workspace/ws-2" });
    actions.dispatch("paseo/settings.toggle");
    expect(did).toEqual([["router-push", "/settings"]]);
  });

  it("navigates to the last workspace when leaving settings on desktop", () => {
    const { actions, did } = createShell({ pathname: "/settings/general", isMobile: false });
    actions.dispatch("paseo/settings.toggle");
    expect(did).toEqual([["navigate-last-workspace"]]);
  });

  it("opens the new workspace route when there is no workspace to return to", () => {
    const { actions, did } = createShell({
      pathname: "/settings/general",
      hasLastWorkspace: false,
    });
    actions.dispatch("paseo/settings.toggle");
    expect(did).toEqual([["navigate-last-workspace"], ["router-replace", "/new"]]);
  });

  it("falls back to router.back() on mobile", () => {
    const { actions, did } = createShell({ pathname: "/settings/general", isMobile: true });
    actions.dispatch("paseo/settings.toggle");
    expect(did).toEqual([["router-back"]]);
  });
});

describe("callbacks and pickers", () => {
  it.each([
    ["paseo/sidebar.toggle.left", "toggle-agent-list"],
    ["paseo/sidebar.toggle.both", "toggle-agent-list"],
    ["paseo/theme.cycle", "cycle-theme"],
    ["paseo/project.open", "open-project-picker"],
  ] as const)("%s → %s", (actionId, effect) => {
    const { actions, did } = createShell();
    expect(actions.dispatch(actionId)).toBe(true);
    expect(did).toEqual([[effect]]);
  });
});

describe("toggle dialogs", () => {
  it("opens the command center directly into the files sub-list from a workspace", () => {
    const { actions } = createShell();
    actions.dispatch("paseo/command-center.files");
    const store = useKeyboardShortcutsStore.getState();
    expect(store.commandCenterOpen).toBe(true);
    expect(store.commandCenterSublist?.id).toBe("files");
  });

  it("leaves the file-search shortcut to the project-picker host outside a workspace", () => {
    const { actions, did } = createShell({ pathname: "/settings", projectPickerHost: true });
    expect(actions.dispatch("paseo/command-center.files")).toBe(true);
    expect(did).toEqual([["project-pick"]]);
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(false);
  });

  it("opens the command center when closed and closes it when open", () => {
    const { actions } = createShell();
    actions.dispatch("paseo/command-center.toggle");
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(true);
    actions.dispatch("paseo/command-center.toggle");
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(false);
  });

  it("opens the command center on the Archived tab", () => {
    const { actions } = createShell();
    actions.dispatch("paseo/command-center.archived");
    const store = useKeyboardShortcutsStore.getState();
    expect(store.commandCenterOpen).toBe(true);
    expect(store.commandCenterTab).toBe("archived");
    expect(store.commandCenterArchivedAgentsExpanded).toBe(false);
  });

  it("switches an open command center to the Archived tab and leaves it open", () => {
    const { actions } = createShell();
    useKeyboardShortcutsStore.getState().setCommandCenterOpen(true, { tab: "workspaces" });
    actions.dispatch("paseo/command-center.archived");
    const store = useKeyboardShortcutsStore.getState();
    expect(store.commandCenterOpen).toBe(true);
    expect(store.commandCenterTab).toBe("archived");
  });

  it("press Cmd+Y while the command center is open switches it to Archived", () => {
    const { press } = createShell();
    useKeyboardShortcutsStore.getState().setCommandCenterOpen(true, { tab: "all" });
    press({ key: "y", code: "KeyY", ctrlKey: true });
    expect(useKeyboardShortcutsStore.getState().commandCenterTab).toBe("archived");
  });

  it("toggles the shortcuts dialog", () => {
    const { actions } = createShell();
    actions.dispatch("paseo/shortcuts-dialog.toggle");
    expect(useKeyboardShortcutsStore.getState().shortcutsDialogOpen).toBe(true);
    actions.dispatch("paseo/shortcuts-dialog.toggle");
    expect(useKeyboardShortcutsStore.getState().shortcutsDialogOpen).toBe(false);
  });
});

describe("workspace switcher", () => {
  it("steps forward and backward", () => {
    const { actions, did } = createShell();
    actions.dispatch("paseo/workspace.switcher.next");
    actions.dispatch("paseo/workspace.switcher.previous");
    expect(did).toEqual([
      ["workspace-switcher-cycle", 1],
      ["workspace-switcher-cycle", -1],
    ]);
  });

  it("declines when the switcher does not take the step", () => {
    const { actions } = createShell({ switcherTakesStep: false });
    expect(actions.dispatch("paseo/workspace.switcher.next")).toBe(false);
  });
});

describe("unknown actions", () => {
  it("dispatches nothing for an id no one registered", () => {
    const { actions, did } = createShell();
    expect(actions.dispatch("totally.made.up")).toBe(false);
    expect(did).toEqual([]);
  });
});

describe("chords on actions only a mounted surface runs", () => {
  it("leave the shared prefix to Command Center while no surface can run them", () => {
    const { press } = createShell({
      overrides: { "workspace-terminal-new-ctrl-shift-t-non-mac": "Ctrl+K J" },
    });

    const result = press({ key: "k", code: "KeyK", ctrlKey: true });

    expect(result.chordPending).toBe(false);
    expect(useKeyboardShortcutsStore.getState().commandCenterOpen).toBe(true);
  });
});
