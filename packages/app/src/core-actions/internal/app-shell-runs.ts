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
  router: {
    push(route: string): void;
    replace(route: string): void;
    back(): void;
  };
  /** The workspace navigation last selected, which can be ahead of the route. */
  selectedWorkspace(): SidebarShortcutWorkspaceTarget | null;
  navigateToWorkspace(target: NavigateToWorkspaceInput): void;
  /** Where a waiting workspace opens: at the chat that asks. */
  findWaitingChat(target: SidebarShortcutWorkspaceTarget): NavigateToWorkspaceInput;
  /** The boxes a waiting workspace wants answered, in the order he goes through them. */
  findWaitingBoxes(target: SidebarShortcutWorkspaceTarget): readonly WaitingBoxAddress[];
  /** Whether the box belongs to the chat on screen. */
  isWaitingBoxHere(box: WaitingBoxAddress): boolean;
  isInWaitingBox(box: WaitingBoxAddress): boolean;
  focusWaitingBox(box: WaitingBoxAddress): void;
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
    shell.navigateToWorkspace({ serverId: target.serverId, workspaceId: target.workspaceId });
  }

  /** Opens a waiting workspace at the chat that asks, in its box when it has one. */
  function goToWaitingWorkspace(target: SidebarShortcutWorkspaceTarget): void {
    const chat = shell.findWaitingChat(target);
    const agentId = chat.target?.kind === "agent" ? chat.target.agentId : null;
    const box = shell.findWaitingBoxes(target).find((entry) => entry.agentId === agentId);
    if (box) goToBox(target, box);
    else shell.navigateToWorkspace(chat);
  }

  /** Opens the chat the box is in, with the keyboard in the box. */
  function goToBox(target: SidebarShortcutWorkspaceTarget, box: WaitingBoxAddress): void {
    shell.navigateToWorkspace({
      serverId: target.serverId,
      workspaceId: target.workspaceId,
      target: { kind: "agent", agentId: box.agentId },
      // A permission is at the end of the chat; the questions bar is there wherever he reads.
      latest: box.kind === "permission",
    });
    shell.focusWaitingBox(box);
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
      // On a phone the list is the destination: you look before you open (the chip marks the chat).
      if (project.lastChat && !shell.isMobile()) {
        shell.navigateToWorkspace(project.lastChat);
      }
    },
    "paseo/workspace.navigate.index": ({ index }) => {
      if (index === undefined) return DECLINED;
      return jumpTo(sidebarTargets()[index - 1] ?? null);
    },
    // The chat he is in comes first: its box, then the others of its workspace, then the next
    // workspace. With no other one waiting it goes round in this one.
    "paseo/workspace.waiting.next": () => {
      const waiting = useKeyboardShortcutsStore.getState().waitingWorkspaces;
      const current = currentWorkspace();
      const boxes =
        current && isWaitingWorkspace(waiting, current) ? shell.findWaitingBoxes(current) : [];
      const at = boxes.findIndex((box) => shell.isInWaitingBox(box));
      const nextHere =
        at === -1 ? (boxes.find((box) => shell.isWaitingBoxHere(box)) ?? boxes[0]) : boxes[at + 1];
      if (current && nextHere) return goToBox(current, nextHere);
      const next = nextWaitingWorkspace(waiting, current);
      if (next) return goToWaitingWorkspace(next);
      if (!current || boxes.length < 2) return DECLINED;
      goToBox(current, boxes[0]);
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
