// Platform-free: Playwright imports this through workspace-deck-retention in plain Node.

export interface SourceFileBudgets {
  readonly highlighted: number;
  readonly plain: number;
}

export interface PlatformResourceBudgets {
  readonly workspaceDeckRetentionLimit: number;
  readonly sourceFileBudgets: SourceFileBudgets;
}

// The open workspace and the last one, so going back and forth builds nothing. Each kept workspace
// costs memory; low memory drops it, see `workspace-deck-memory.ts`.
const MOBILE_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 1,
  sourceFileBudgets: { highlighted: 1024 * 1024, plain: 10 * 1024 * 1024 },
};

const TABLET_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  ...MOBILE_RESOURCE_BUDGETS,
  workspaceDeckRetentionLimit: 3,
};

const WEB_RESOURCE_BUDGETS: PlatformResourceBudgets = {
  workspaceDeckRetentionLimit: 10,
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
