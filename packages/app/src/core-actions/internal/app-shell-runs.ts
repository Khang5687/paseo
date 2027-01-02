import type { ActionDeclined, ActionHandler } from "@/actions";
import { COMMAND_CENTER_FILES_SUBLIST_ID } from "@/command-center/sublist";
import { isWaitingWorkspace, nextWaitingWorkspace } from "@/components/sidebar/jump-targets";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import {
  buildNewWorkspaceRoute,
  buildSettingsRoute,
  parseHostWorkspaceRouteFromPathname,
} from "@/utils/host-routes";
import {
  getRelativeSidebarShortcutTarget,
  type SidebarShortcutWorkspaceTarget,
} from "@/utils/sidebar-shortcuts";
import type { WaitingBoxAddress } from "@/waiting-focus";
import { findStopWithoutKeyboard, rememberStop, type WaitingStop } from "@/waiting-focus/stops";

const DECLINED: ActionDeclined = { handled: false };

/** The core actions the app shell runs. Every other core action runs only in a mounted surface. */
export const APP_SHELL_ACTION_IDS = [
  "paseo/project.open",
  "paseo/settings.toggle",
  "paseo/command-center.toggle",
  "paseo/command-center.files",
  "paseo/command-center.archived",
  "paseo/shortcuts-dialog.toggle",
  "paseo/theme.cycle",
  "paseo/sidebar.toggle.left",
  "paseo/sidebar.toggle.both",
  "paseo/sidebar.project.navigate.index",
  "paseo/workspace.navigate.index",
  "paseo/workspace.waiting.next",
  "paseo/workspace.previous",
  "paseo/workspace.next",
  "paseo/workspace.switcher.next",
  "paseo/workspace.switcher.previous",
] as const;

export type AppShellActionId = (typeof APP_SHELL_ACTION_IDS)[number];

/** The app shell's `run` for each action it owns. */
export type AppShellRuns = Readonly<Record<AppShellActionId, ActionHandler>>;

/** What the app shell's actions act on: the route, navigation, and the shell's own toggles. */
export interface AppShell {
  pathname(): string;
  isMobile(): boolean;
  /** The chat list lies over the chat (phones, upright tablets) instead of beside it. */
  agentListOverlays(): boolean;
  router: {
    push(route: string): void;
    replace(route: string): void;
    back(): void;
  };
  /** The workspace navigation last selected, which can be ahead of the route. */
  selectedWorkspace(): SidebarShortcutWorkspaceTarget | null;
  navigateToWorkspace(target: NavigateToWorkspaceInput): void;
  /** The chats a waiting workspace wants him in, in the order he goes through them. */
  findWaitingStops(target: SidebarShortcutWorkspaceTarget): readonly WaitingStop[];
  /** The chat in the focused pane of the open workspace, if it shows one. */
  agentIdsOnScreen(workspace: SidebarShortcutWorkspaceTarget): readonly string[];
  /** False on native, where a box never has the keyboard. */
  boxesTakeKeyboard: boolean;
  /** Whether the box belongs to the chat on screen. */
  isWaitingBoxHere(box: WaitingBoxAddress): boolean;
  isInWaitingBox(box: WaitingBoxAddress): boolean;
  focusWaitingBox(box: WaitingBoxAddress): void;
  /** Gives up on a box on its way, which else keeps the keyboard from the next chat. */
  forgetWaitingBox(): void;
  /** Returns whether there was a workspace to go back to. */
  navigateToLastWorkspace(): boolean;
  /** Returns whether the switcher took the step. */
  cycleWorkspaceSwitcher(delta: 1 | -1): boolean;
  openProjectPicker(): void;
  toggleAgentList(): void;
  /** Filters the sidebar to one project and opens the agent list. */
  showSidebarProject(projectViewKey: string): void;
  cycleTheme(): void;
  dispatch(actionId: string): boolean;
}

/**
 * The app shell's `run` for the core actions no screen owns: navigation,
 * global toggles, and the fallbacks a focused workspace declines.
 */
export function createAppShellRuns(shell: AppShell): AppShellRuns {
  function sidebarTargets(): readonly SidebarShortcutWorkspaceTarget[] {
    return useKeyboardShortcutsStore.getState().sidebarShortcutWorkspaceTargets;
  }

  function jumpTo(target: SidebarShortcutWorkspaceTarget | null): void | ActionDeclined {
    if (!target) return DECLINED;
    shell.forgetWaitingBox();
    shell.navigateToWorkspace({ serverId: target.serverId, workspaceId: target.workspaceId });
  }

  /** Opens the chat that asks, with the keyboard in its box when it has one. */
  function goToStop(target: SidebarShortcutWorkspaceTarget, { agentId, box }: WaitingStop): void {
    shell.forgetWaitingBox();
    shell.navigateToWorkspace({
      serverId: target.serverId,
      workspaceId: target.workspaceId,
      target: { kind: "agent", agentId },
      // What waits is at the end of the chat, but the questions bar is there wherever he reads.
      latest: box?.kind !== "questions",
    });
    if (box) shell.focusWaitingBox(box);
    rememberStop(agentId);
  }

  /** The stops of the open workspace, and the one after where he is. */
  function stopsHere(current: SidebarShortcutWorkspaceTarget) {
    const stops = shell.findWaitingStops(current);
    const onScreen = shell.agentIdsOnScreen(current);
    const isAt = (test: (box: WaitingBoxAddress) => boolean) => (stop: WaitingStop) =>
      stop.box !== null && test(stop.box);
    let at = findStopWithoutKeyboard(stops, onScreen, shell.boxesTakeKeyboard);
    if (at === -1) at = stops.findIndex(isAt((box) => shell.isInWaitingBox(box)));
    if (at !== -1) return { stops, next: stops[at + 1] };
    const next =
      stops.find(isAt((box) => shell.isWaitingBoxHere(box))) ??
      stops.find(({ agentId, box }) => box !== null || !onScreen.includes(agentId));
    return { stops, next };
  }

  function currentWorkspace(): SidebarShortcutWorkspaceTarget | null {
    const current =
      shell.selectedWorkspace() ?? parseHostWorkspaceRouteFromPathname(shell.pathname());
    return current ? { serverId: current.serverId, workspaceId: current.workspaceId } : null;
  }

  function jumpRelative(delta: 1 | -1): void | ActionDeclined {
    const targets = sidebarTargets();
    if (targets.length === 0) return DECLINED;
    return jumpTo(
      getRelativeSidebarShortcutTarget({ targets, currentTarget: currentWorkspace(), delta }),
    );
  }

  function cycleSwitcher(delta: 1 | -1): void | ActionDeclined {
    return shell.cycleWorkspaceSwitcher(delta) ? undefined : DECLINED;
  }

  return {
    "paseo/project.open": () => shell.openProjectPicker(),
    "paseo/settings.toggle": () => {
      if (!shell.pathname().startsWith("/settings")) {
        shell.router.push(buildSettingsRoute());
      } else if (!shell.isMobile()) {
        returnFromSettings(shell);
      } else {
        shell.router.back();
      }
    },
    "paseo/command-center.toggle": () => {
      const store = useKeyboardShortcutsStore.getState();
      store.setCommandCenterOpen(!store.commandCenterOpen);
    },
    "paseo/command-center.files": () => {
      if (!parseHostWorkspaceRouteFromPathname(shell.pathname())) {
        return shell.dispatch("paseo/workspace.project.pick") ? undefined : DECLINED;
      }
      useKeyboardShortcutsStore
        .getState()
        .setCommandCenterOpen(true, { sublistId: COMMAND_CENTER_FILES_SUBLIST_ID });
    },
    "paseo/command-center.archived": () => {
      useKeyboardShortcutsStore.getState().showCommandCenterTab("archived");
    },
    "paseo/shortcuts-dialog.toggle": () => {
      const store = useKeyboardShortcutsStore.getState();
      store.setShortcutsDialogOpen(!store.shortcutsDialogOpen);
    },
    "paseo/theme.cycle": () => shell.cycleTheme(),
    // A focused workspace takes both sidebars first; elsewhere only the agent list exists.
    "paseo/sidebar.toggle.left": () => shell.toggleAgentList(),
    "paseo/sidebar.toggle.both": () => shell.toggleAgentList(),
    "paseo/sidebar.project.navigate.index": ({ index }) => {
      if (index === undefined) return DECLINED;
      const project =
        useKeyboardShortcutsStore.getState().sidebarShortcutProjects[index - 1] ?? null;
      if (!project) return DECLINED;
      shell.showSidebarProject(project.projectViewKey);
      // Over the chat, the list is the destination: you look before you open (a tag marks the chat).
      if (project.lastChat && !shell.agentListOverlays()) {
        shell.navigateToWorkspace(project.lastChat);
      }
    },
    "paseo/workspace.navigate.index": ({ index }) => {
      if (index === undefined) return DECLINED;
      return jumpTo(sidebarTargets()[index - 1] ?? null);
    },
    // The chat he is in comes first: its box, then the other chats of its workspace, then the next
    // workspace. With no other one waiting it goes round in this one.
    "paseo/workspace.waiting.next": () => {
      const waiting = useKeyboardShortcutsStore.getState().waitingWorkspaces;
      const current = currentWorkspace();
      const here = current && isWaitingWorkspace(waiting, current) ? stopsHere(current) : null;
      if (current && here?.next) return goToStop(current, here.next);
      const next = nextWaitingWorkspace(waiting, current);
      if (next) {
        const [first] = shell.findWaitingStops(next);
        return first ? goToStop(next, first) : jumpTo(next);
      }
      if (!current || !here || here.stops.length < 2) return DECLINED;
      goToStop(current, here.stops[0]);
    },
    "paseo/workspace.previous": () => jumpRelative(-1),
    "paseo/workspace.next": () => jumpRelative(1),
    "paseo/workspace.switcher.next": () => cycleSwitcher(1),
    "paseo/workspace.switcher.previous": () => cycleSwitcher(-1),
  };
}

/** Leaves Settings for the workspace it was opened from, or the new workspace screen. */
export function returnFromSettings(shell: Pick<AppShell, "navigateToLastWorkspace" | "router">) {
  if (!shell.navigateToLastWorkspace()) {
    shell.router.replace(buildNewWorkspaceRoute());
  }
}
