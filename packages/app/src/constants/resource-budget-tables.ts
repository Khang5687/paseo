// Platform-free: Playwright imports this through workspace-deck-retention in plain Node.

export interface SourceFileBudgets {
  readonly highlighted: number;
  readonly plain: number;
}

export interface PlatformResourceBudgets {
  readonly workspaceDeckRetentionLimit: number;
  /** Tabs a pane keeps mounted, beyond any with unsaved changes. */
  readonly mountedTabsPerPane: number;
  /** Chats whose transcript stays in memory after no view shows them or keeps them mounted. */
  readonly hiddenTimelineRetentionLimit: number;
  readonly sourceFileBudgets: SourceFileBudgets;
}

// One screen, rebound to the next workspace: on a phone a second kept workspace made every open
// slower than it made going back faster.
const MOBILE_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 1,
  mountedTabsPerPane: 3,
  hiddenTimelineRetentionLimit: 6,
  sourceFileBudgets: { highlighted: 1024 * 1024, plain: 10 * 1024 * 1024 },
};

// The open workspace and the last two, so going back and forth builds nothing. Each kept workspace
// costs memory; low memory drops it, see `workspace-deck-memory.ts`.
const TABLET_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  ...MOBILE_RESOURCE_BUDGETS,
  workspaceDeckRetentionLimit: 3,
};

const WEB_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 10,
  mountedTabsPerPane: 3,
  hiddenTimelineRetentionLimit: 8,
  sourceFileBudgets: { highlighted: 10 * 1024 * 1024, plain: 50 * 1024 * 1024 },
};

/** Native phones and tablets use mobile memory budgets; web and Electron use desktop budgets. */
export function resolveResourceBudgets(input: {
  isNative: boolean;
  isTablet?: boolean;
}): PlatformResourceBudgets {
  if (!input.isNative) return WEB_RESOURCE_BUDGETS;
  return input.isTablet ? TABLET_RESOURCE_BUDGETS : MOBILE_RESOURCE_BUDGETS;
}
