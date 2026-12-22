import { MIN_DESKTOP_CENTER_WIDTH } from "@/components/desktop-sidebar-layout";
import { MIN_EXPLORER_SIDEBAR_WIDTH } from "@/components/explorer-sidebar-layout";
import { PROJECT_RAIL_WIDTH } from "@/components/sidebar/project-strip-model";
import type { ShellIntent } from "@/shell-layout/types";

/** An upright iPad is narrower than this, and keeps one file at a time as a tab. */
const MIN_VIEWPORT_WIDTH = 900;
/** The file's share of the row right of the rail: 640 of an iPad's 1180, and 488 for the chat. */
const FILE_SHARE = 0.567;

export function canReadChangedFileBeside(input: {
  viewportWidth: number;
  touchScreen: boolean;
  finePointer: boolean;
  /** A book fold already splits the window in two halves of its own. */
  hasDivision: boolean;
}): boolean {
  return (
    input.touchScreen &&
    !input.finePointer &&
    !input.hasDivision &&
    input.viewportWidth >= MIN_VIEWPORT_WIDTH
  );
}

type SidebarIntent = Pick<
  ShellIntent,
  "leadingPreferredWidth" | "trailingWantedOpen" | "trailingPreferredWidth" | "trailingMinWidth"
>;

/**
 * The sidebar half of the shell intent while a changed file is open. The solver knows no rail, so
 * the rail's width travels inside the trailing region: the center then comes out at its real width.
 */
export function resolveChangedFileShellIntent(input: {
  usableWidth: number;
  railShown: boolean;
  leadingPreferredWidth: number;
}): SidebarIntent {
  const { usableWidth, railShown } = input;
  const railWidth = railShown ? PROJECT_RAIL_WIDTH : 0;
  const fileWidth = Math.round((usableWidth - PROJECT_RAIL_WIDTH) * FILE_SHARE);
  const trailingMinWidth = MIN_EXPLORER_SIDEBAR_WIDTH + railWidth;
  return {
    // Opened again over the file, the chat list still docks; the file gives up the room.
    leadingPreferredWidth: Math.min(
      input.leadingPreferredWidth,
      usableWidth - MIN_DESKTOP_CENTER_WIDTH - trailingMinWidth,
    ),
    trailingWantedOpen: true,
    trailingPreferredWidth: fileWidth + railWidth,
    trailingMinWidth,
  };
}
