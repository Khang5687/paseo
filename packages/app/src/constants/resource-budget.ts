import { Platform } from "react-native";
import { isNative } from "./platform";
import { resolveResourceBudgets } from "./resource-budget-tables";

const RESOURCE_BUDGETS = resolveResourceBudgets({
  isNative,
  isTablet: Platform.OS === "ios" && Platform.isPad,
});

export const workspaceDeckRetentionLimit = RESOURCE_BUDGETS.workspaceDeckRetentionLimit;
export const sourceFileBudgets = RESOURCE_BUDGETS.sourceFileBudgets;
