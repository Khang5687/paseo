import { useMemo } from "react";
import { getDisplayPlatform, type KeyboardInputEvent, useKeybindings } from "@/keyboard";
import { useKeyboardShortcuts } from "@/keyboard/use-shortcuts";
import {
  cancelWorkspaceSwitcherIfPending,
  handleWorkspaceSwitcherBlur,
  handleWorkspaceSwitcherKeyUp,
} from "@/workspace-switcher";
import { getIndexJumpBadgeGroups } from "./workspace-keys";

const SIDEBAR_ACTION_PREFIX = "paseo/sidebar.";

function isEscape(event: KeyboardInputEvent): boolean {
  return event.key === "Escape" || event.code === "Escape";
}

/**
 * Runs the app's keyboard shortcuts with the core actions' key policy: Escape
 * cancels a pending workspace switch, the switcher commits on modifier release,
 * and a sidebar shortcut leaves focus mode.
 */
export function useCoreKeyboardShortcuts(input: {
  enabled: boolean;
  isMobile: boolean;
  isWorkspaceFocusModeEnabled: boolean;
  exitFocusMode: () => void;
}): void {
  const bindings = useKeybindings();
  // Holding the modifiers of a digit jump reveals that group's number badges:
  // the project strip for one group, the sidebar rows for the other. Derived
  // from the effective bindings, so a jump the user unassigned or rebound to
  // one digit never shows badges.
  const badgeGroups = useMemo(
    () => getIndexJumpBadgeGroups(getDisplayPlatform(), bindings),
    [bindings],
  );
  useKeyboardShortcuts({
    enabled: input.enabled,
    isMobile: input.isMobile,
    badgeGroups,
    claimKeyDown: (event) => isEscape(event) && cancelWorkspaceSwitcherIfPending(),
    keyUp: handleWorkspaceSwitcherKeyUp,
    blur: handleWorkspaceSwitcherBlur,
    handled: (result) => {
      if (
        input.isWorkspaceFocusModeEnabled &&
        result.binding?.actionId.startsWith(SIDEBAR_ACTION_PREFIX)
      ) {
        input.exitFocusMode();
      }
    },
  });
}
