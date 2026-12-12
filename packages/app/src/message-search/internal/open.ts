import { usePanelStore } from "@/stores/panel-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { requestMessageJump } from "./jump";
import type { MessageMatch } from "./merge";

/** The first marked part of the snippet, as the message spells it, or the query when none is. */
export function matchNeedle(match: MessageMatch, query: string): string {
  const range = match.hit.ranges[0];
  const marked = range ? match.hit.snippet.slice(range.start, range.end).trim() : "";
  return marked || query.trim();
}

/**
 * Opens the chat on the matched message, archived or not. With `find`, the chat opens find on it
 * instead, to step through every match.
 */
export function openMessageMatch(match: MessageMatch, query: string, find: boolean): void {
  requestMessageJump({
    serverId: match.serverId,
    agentId: match.agentId,
    epoch: match.hit.epoch,
    seq: match.hit.seq,
    role: match.hit.role,
    needle: matchNeedle(match, query),
    find: find ? query.trim() : null,
  });
  navigateToAgent({
    serverId: match.serverId,
    agentId: match.agentId,
    workspaceId: match.workspaceId,
    pin: true,
  });
  // An archived workspace is left out of the host's list, so navigation reveals nothing: on a
  // phone, show the chat over whatever was opened to choose it.
  usePanelStore.getState().showMobileAgent();
}
