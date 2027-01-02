import type { WideSidebarMenuToggleSlot } from "@/components/headers/sidebar-menu-toggle";
import { HEADER_CONTROL_HEIGHT, resolveLayoutValue } from "@/components/ui/control-geometry";
import {
  FLOATING_CAPSULE_PITCH,
  FLOATING_CONTROL_SIZE,
  FLOATING_GAP,
  FLOATING_RAIL,
} from "@/components/ui/floating-control";
import type { ToolbarStyle } from "@/components/ui/toolbar-chrome-model";

/** Minimum title + project width preserved before wide touch folds labelled accessories into More. */
export const MIN_WIDE_TOUCH_TITLE_WIDTH = 140;

const INLINE_CONTROL_GAP = 8;
/** Scripts (~50) + gap (8) + Commit split button (~122). */
const CORE_ACCESSORIES_BUDGET = 180;
/**
 * Floor budget for the standard single-plugin + Scripts + Commit header (~102 + 8 + 180 = 290pt),
 * so narrow wide-touch rows (514pt iPad portrait, 509pt Duo portrait) collapse consistently even
 * before plugin buttons load.
 */
const BASE_ACCESSORIES_BUDGET = 290;
/** Extra width reserved when web-only `Open in editor` is available on tablet browsers. */
const OPEN_IN_EDITOR_BUDGET = 64;
const CAPSULE_END_ALLOWANCE = FLOATING_CONTROL_SIZE - FLOATING_CAPSULE_PITCH;

export interface WideWorkspaceAccessoriesFitInput {
  readonly toolbarStyle: ToolbarStyle;
  readonly centerWidth: number;
  readonly topRightObstructionWidth: number;
  readonly leadingSlot: WideSidebarMenuToggleSlot;
  /** Icons in a capsule of their own after the sidebar toggle. */
  readonly leadingCapsuleIcons?: number;
  readonly actionsInVerticalBar: boolean;
  /** Worst-case inline width of workspace plugin header buttons from `@/plugins`. */
  readonly pluginButtonsMaxWidth?: number;
  readonly hasHostNotice?: boolean;
  /** Icons the trailing capsule has besides the host notice, Explorer and ⋯. */
  readonly extraTrailingIcons?: number;
  readonly hasOpenInEditor?: boolean;
}

const PLACEHOLDER_SLOT_WIDTH = resolveLayoutValue(HEADER_CONTROL_HEIGHT, { compactLayout: true });

/** One horizontal capsule and the gap beside it. */
function resolveCapsuleWidth(iconCount: number): number {
  if (iconCount === 0) return 0;
  return CAPSULE_END_ALLOWANCE + iconCount * FLOATING_CAPSULE_PITCH + FLOATING_GAP;
}

function resolveLeadingSlotWidth(slot: WideSidebarMenuToggleSlot): number {
  if (slot === "button") return FLOATING_CONTROL_SIZE + FLOATING_GAP;
  if (slot === "placeholder") return PLACEHOLDER_SLOT_WIDTH + FLOATING_GAP;
  return 0;
}

/**
 * Keeps labelled workspace accessories as 32pt inline bordered controls when usable top-row width
 * can preserve at least 140pt for title + project, and folds them into the workspace `⋯` menu
 * when narrower. Pointer desktop (`bare-icon`) never collapses accessories.
 */
export function shouldCollapseWideWorkspaceAccessories(
  input: WideWorkspaceAccessoriesFitInput,
): boolean {
  if (input.toolbarStyle === "bare-icon") {
    return false;
  }
  if (input.centerWidth <= 0) {
    return false;
  }

  const trailingInset =
    input.topRightObstructionWidth > 0 ? input.topRightObstructionWidth : FLOATING_RAIL;
  const usableRowWidth = input.centerWidth - FLOATING_RAIL - trailingInset;
  const leadingWidth =
    resolveLeadingSlotWidth(input.leadingSlot) +
    resolveCapsuleWidth(input.leadingCapsuleIcons ?? 0);

  let barIconCount = 0;
  if (!input.actionsInVerticalBar) barIconCount = input.hasHostNotice ? 3 : 2;
  const trailingCapsuleWidth = resolveCapsuleWidth(barIconCount + (input.extraTrailingIcons ?? 0));

  const pluginButtonsWidth = input.pluginButtonsMaxWidth ?? 0;
  const actualAccessoriesWidth =
    (pluginButtonsWidth > 0 ? pluginButtonsWidth + INLINE_CONTROL_GAP : 0) +
    CORE_ACCESSORIES_BUDGET;
  const accessoriesReserve =
    Math.max(BASE_ACCESSORIES_BUDGET, actualAccessoriesWidth) +
    (input.hasOpenInEditor ? OPEN_IN_EDITOR_BUDGET : 0) +
    FLOATING_GAP;
  const remainingTitleWidth =
    usableRowWidth - leadingWidth - trailingCapsuleWidth - accessoriesReserve;

  return remainingTitleWidth < MIN_WIDE_TOUCH_TITLE_WIDTH;
}
