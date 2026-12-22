import type { Theme } from "@/styles/theme";
import type { SidebarStateBucket } from "@/utils/sidebar-agent-state";

/**
 * The status a dot paints. `needs_command` is a `needs_input` that waits only on C-number commands
 * (`isAgentWaitingOnlyOnCommands`, the workspace's `commandsOnly`): it still counts as waiting on
 * the user everywhere, and only its colour differs (owner decision Q604).
 */
export type StatusDotBucket = SidebarStateBucket | "needs_command";

export function getStatusDotColor(input: {
  theme: Theme;
  bucket: StatusDotBucket;
  showDoneAsInactive?: boolean;
}): string | null {
  const { theme, bucket, showDoneAsInactive = false } = input;

  // The one place the statusDot* band is read. Dots sit louder than the check icons and host
  // badges on the same row — see the band's note in theme.ts — so going through the status
  // family here instead would quietly put the row's state below its metadata.
  //
  // Every token here is one row of Settings > Appearance > Dot colours (`DOT_COLOR_KINDS`):
  // needs_input is theme.colors.signature (Asks you), needs_command statusDotCommand, and so on.
  switch (bucket) {
    case "needs_input":
      return theme.colors.signature;
    case "needs_command":
      return theme.colors.statusDotCommand;
    case "failed":
      return theme.colors.statusDotDanger;
    case "running":
      return theme.colors.statusDotRunning;
    case "waiting":
      return theme.colors.statusDotWaiting;
    case "attention":
      return theme.colors.statusDotSuccess;
    case "done":
      return showDoneAsInactive ? theme.colors.border : null;
  }
}
