import { create } from "zustand";
import type { CommandCenterActiveSublist } from "@/command-center/sublist";
import type { CommandCenterTab } from "@/command-center/tabs";
import type { JumpTarget } from "@/components/sidebar/jump-targets";
import type { ShortcutBadgeTarget } from "@/keyboard/shortcut-badges";
import type {
  SidebarShortcutProjectTarget,
  SidebarShortcutWorkspaceTarget,
} from "@/utils/sidebar-shortcuts";

const SHORTCUT_BADGE_DELAY_MS = 150;

export interface CommandCenterOpenOptions {
  tab?: CommandCenterTab;
  sublistId?: string;
  /** The sub-list an earlier opening was on, for a Back that returns to it. */
  sublist?: CommandCenterActiveSublist | null;
  /** What the field starts with. */
  query?: string;
  /** Archived lists every archived agent of the workspace, not only the latest few. */
  archivedAgentsExpanded?: boolean;
}

interface KeyboardShortcutsState {
  commandCenterOpen: boolean;
  /** The root tab the open command center shows. Every opening starts on the tab it asks for. */
  commandCenterTab: CommandCenterTab;
  /** Active drill-down sub-list, or null at the root view. Cleared on close. */
  commandCenterSublist: CommandCenterActiveSublist | null;
  /** What the search field of this opening starts with. */
  commandCenterInitialQuery: string;
  /** Archived lists every archived agent, not only the latest few. Cleared on close. */
  commandCenterArchivedAgentsExpanded: boolean;
  shortcutsDialogOpen: boolean;
  capturingShortcut: boolean;
  /** The number-badge group whose modifiers are held right now. */
  heldBadgeTarget: ShortcutBadgeTarget | null;
  /** The number-badge group on screen: `heldBadgeTarget`, once it has been held for a moment. */
  shortcutBadgeTarget: ShortcutBadgeTarget | null;
  /** Sidebar-visible workspace targets (up to 9), in top-to-bottom visual order. */
  sidebarShortcutWorkspaceTargets: SidebarShortcutWorkspaceTarget[];
  /** Project strip entries by strip position: index 0 answers the first digit. */
  sidebarShortcutProjects: SidebarShortcutProjectTarget[];
  /** Workspaces waiting on you in every project, the one that waited longest first. */
  waitingWorkspaces: JumpTarget[];

  setCommandCenterOpen: (open: boolean, options?: CommandCenterOpenOptions) => void;
  setCommandCenterTab: (tab: CommandCenterTab) => void;
  /** Opens Command Center on `tab`, or shows `tab` at the root of the open one. */
  showCommandCenterTab: (tab: CommandCenterTab) => void;
  expandCommandCenterArchivedAgents: () => void;
  setCommandCenterSublist: (sublist: CommandCenterActiveSublist | null) => void;
  setShortcutsDialogOpen: (open: boolean) => void;
  setCapturingShortcut: (capturing: boolean) => void;
  setHeldBadgeTarget: (target: ShortcutBadgeTarget | null) => void;
  setSidebarShortcutWorkspaceTargets: (targets: SidebarShortcutWorkspaceTarget[]) => void;
  setSidebarShortcutProjects: (projects: SidebarShortcutProjectTarget[]) => void;
  setJumpTargets: (input: { waitingWorkspaces: JumpTarget[] }) => void;
  resetModifiers: () => void;
}

function requestedSublist(
  options: CommandCenterOpenOptions | undefined,
): CommandCenterActiveSublist | null {
  if (options?.sublistId) return { id: options.sublistId, openedDirectly: true };
  return options?.sublist ?? null;
}

let badgeTimer: ReturnType<typeof setTimeout> | null = null;

function updateBadgeTimer(
  set: (partial: Partial<KeyboardShortcutsState>) => void,
  get: () => KeyboardShortcutsState,
) {
  const { heldBadgeTarget } = get();

  if (badgeTimer) {
    clearTimeout(badgeTimer);
    badgeTimer = null;
  }

  if (heldBadgeTarget) {
    badgeTimer = setTimeout(() => {
      set({ shortcutBadgeTarget: heldBadgeTarget });
    }, SHORTCUT_BADGE_DELAY_MS);
  } else {
    set({ shortcutBadgeTarget: null });
  }
}

export const useKeyboardShortcutsStore = create<KeyboardShortcutsState>((set, get) => ({
  commandCenterOpen: false,
  commandCenterTab: "all",
  commandCenterSublist: null,
  commandCenterInitialQuery: "",
  commandCenterArchivedAgentsExpanded: false,
  shortcutsDialogOpen: false,
  capturingShortcut: false,
  heldBadgeTarget: null,
  shortcutBadgeTarget: null,
  sidebarShortcutWorkspaceTargets: [],
  sidebarShortcutProjects: [],
  waitingWorkspaces: [],

  setCommandCenterOpen: (open, options) =>
    set({
      commandCenterOpen: open,
      commandCenterTab: open ? (options?.tab ?? "all") : "all",
      commandCenterSublist: open ? requestedSublist(options) : null,
      commandCenterInitialQuery: open ? (options?.query ?? "") : "",
      commandCenterArchivedAgentsExpanded: open && options?.archivedAgentsExpanded === true,
    }),
  setCommandCenterTab: (tab) => set({ commandCenterTab: tab }),
  showCommandCenterTab: (tab) => {
    if (!get().commandCenterOpen) {
      get().setCommandCenterOpen(true, { tab });
      return;
    }
    set({ commandCenterTab: tab, commandCenterSublist: null });
  },
  expandCommandCenterArchivedAgents: () => set({ commandCenterArchivedAgentsExpanded: true }),
  setCommandCenterSublist: (sublist) => set({ commandCenterSublist: sublist }),
  setShortcutsDialogOpen: (open) => set({ shortcutsDialogOpen: open }),
  setCapturingShortcut: (capturing) => set({ capturingShortcut: capturing }),
  setHeldBadgeTarget: (target) => {
    if (get().heldBadgeTarget === target) return;
    set({ heldBadgeTarget: target });
    updateBadgeTimer(set, get);
  },
  setSidebarShortcutWorkspaceTargets: (targets) =>
    set({ sidebarShortcutWorkspaceTargets: targets }),
  setSidebarShortcutProjects: (projects) => set({ sidebarShortcutProjects: projects }),
  setJumpTargets: ({ waitingWorkspaces }) => set({ waitingWorkspaces }),
  resetModifiers: () => {
    set({ heldBadgeTarget: null });
    updateBadgeTimer(set, get);
  },
}));
