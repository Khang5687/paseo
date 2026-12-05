import { create } from "zustand";
import type { CommandCenterActiveSublist } from "@/command-center/sublist";
import type { CommandCenterTab } from "@/command-center/tabs";
import type { JumpTarget } from "@/components/sidebar/jump-targets";
import type { ShortcutBadgeTarget } from "@/keyboard/keyboard-shortcuts";
import type {
  SidebarShortcutProjectTarget,
  SidebarShortcutWorkspaceTarget,
} from "@/utils/sidebar-shortcuts";

const SHORTCUT_BADGE_DELAY_MS = 150;

export interface CommandCenterOpenOptions {
  tab?: CommandCenterTab;
  sublistId?: string;
}

interface KeyboardShortcutsState {
  commandCenterOpen: boolean;
  /** The root tab the open command center shows. Every opening starts on the tab it asks for. */
  commandCenterTab: CommandCenterTab;
  /** Active drill-down sub-list, or null at the root view. Cleared on close. */
  commandCenterSublist: CommandCenterActiveSublist | null;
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
  /** `serverId:workspaceId` of every workspace the sidebar lists, filters aside. */
  listedWorkspaceKeys: ReadonlySet<string>;

  setCommandCenterOpen: (open: boolean, options?: CommandCenterOpenOptions) => void;
  setCommandCenterTab: (tab: CommandCenterTab) => void;
  setCommandCenterSublist: (sublist: CommandCenterActiveSublist | null) => void;
  setShortcutsDialogOpen: (open: boolean) => void;
  setCapturingShortcut: (capturing: boolean) => void;
  setHeldBadgeTarget: (target: ShortcutBadgeTarget | null) => void;
  setSidebarShortcutWorkspaceTargets: (targets: SidebarShortcutWorkspaceTarget[]) => void;
  setSidebarShortcutProjects: (projects: SidebarShortcutProjectTarget[]) => void;
  setJumpTargets: (input: {
    waitingWorkspaces: JumpTarget[];
    listedWorkspaceKeys: ReadonlySet<string>;
  }) => void;
  resetModifiers: () => void;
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
  shortcutsDialogOpen: false,
  capturingShortcut: false,
  heldBadgeTarget: null,
  shortcutBadgeTarget: null,
  sidebarShortcutWorkspaceTargets: [],
  sidebarShortcutProjects: [],
  waitingWorkspaces: [],
  listedWorkspaceKeys: new Set(),

  setCommandCenterOpen: (open, options) =>
    set({
      commandCenterOpen: open,
      commandCenterTab: open ? (options?.tab ?? "all") : "all",
      commandCenterSublist:
        open && options?.sublistId ? { id: options.sublistId, openedDirectly: true } : null,
    }),
  setCommandCenterTab: (tab) => set({ commandCenterTab: tab }),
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
  setJumpTargets: ({ waitingWorkspaces, listedWorkspaceKeys }) =>
    set({ waitingWorkspaces, listedWorkspaceKeys }),
  resetModifiers: () => {
    set({ heldBadgeTarget: null });
    updateBadgeTimer(set, get);
  },
}));
