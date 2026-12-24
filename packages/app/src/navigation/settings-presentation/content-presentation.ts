export interface SettingsTransitionEvent {
  data: { closing: boolean };
}

export interface SettingsBeforeRemoveEvent {
  data: { action: { type: string } };
  preventDefault: () => void;
}

export interface SettingsTransitionNavigation {
  addListener: (
    event: "transitionStart" | "transitionEnd",
    listener: (event: SettingsTransitionEvent) => void,
  ) => () => void;
}

export interface SettingsBeforeRemoveNavigation {
  addListener: (
    event: "beforeRemove",
    listener: (event: SettingsBeforeRemoveEvent) => void,
  ) => () => void;
}

export function attachSettingsNativeTransitions(input: {
  isWebPlatform: boolean;
  navigation: SettingsTransitionNavigation;
  onPresent: () => void;
}): () => void {
  if (input.isWebPlatform) return () => {};
  const handleTransition = ({ data }: SettingsTransitionEvent) => {
    if (!data.closing) input.onPresent();
  };
  const unsubscribeStart = input.navigation.addListener("transitionStart", handleTransition);
  const unsubscribeEnd = input.navigation.addListener("transitionEnd", handleTransition);
  return () => {
    unsubscribeStart();
    unsubscribeEnd();
  };
}

export interface SettingsBack {
  /** Opens the sidebar for this Back, or false when this visit already had its turn. */
  offerSidebar: (open: () => void) => boolean;
  /** Whether Back put the sidebar on screen, so the next Back leaves Settings with it. */
  openedSidebar: () => boolean;
  sidebarClosed: () => void;
  leaveSettings: () => void;
}

/**
 * What Back means in one visit to Settings: the first one opens the sidebar, the next one leaves.
 * Without the memory the sidebar and Settings keep uncovering each other and Back never gets out.
 */
export function createSettingsBack(): SettingsBack {
  let sidebar: "notOffered" | "open" | "offered" = "notOffered";
  return {
    offerSidebar(open) {
      if (sidebar !== "notOffered") return false;
      sidebar = "open";
      open();
      return true;
    },
    openedSidebar: () => sidebar === "open",
    sidebarClosed() {
      if (sidebar === "open") sidebar = "offered";
    },
    leaveSettings() {
      sidebar = "notOffered";
    },
  };
}

export function attachSettingsRootBackGuard(input: {
  isWebPlatform: boolean;
  isRoot: boolean;
  isCompact: boolean;
  canOpenSidebar: boolean;
  navigation: SettingsBeforeRemoveNavigation;
  back: SettingsBack;
  isSidebarOpen: () => boolean;
  onOpenSidebar: () => void;
}): () => void {
  if (input.isWebPlatform || !input.isRoot || !input.isCompact || !input.canOpenSidebar) {
    return () => {};
  }
  return input.navigation.addListener("beforeRemove", (event) => {
    const actionType = event.data.action.type;
    if (actionType !== "GO_BACK" && actionType !== "POP") {
      return;
    }
    if (input.isSidebarOpen()) {
      return;
    }
    if (input.back.offerSidebar(input.onOpenSidebar)) event.preventDefault();
  });
}

export function presentSettingsWebContent(input: {
  isWebPlatform: boolean;
  focused: boolean;
  onPresent: () => void;
}): void {
  if (input.isWebPlatform && input.focused) input.onPresent();
}
