import { codeRunFenceHash } from "@getpaseo/protocol/command-run";

const SEPARATOR = "\u0000";

/** The runs of one chat on one host. */
export function codeRunChatKey(serverId: string, agentId: string): string {
  return `${serverId}${SEPARATOR}${agentId}`;
}

/**
 * One block's run in one message, the same on every device. `serverId` is the host the run lives
 * on, which a fence's `host=` can make another host than the chat's.
 */
export function codeRunKey(
  serverId: string,
  scope: { agentId: string; messageKey: string },
  codeHash: string,
): string {
  return [
    codeRunChatKey(serverId, scope.agentId),
    codeRunFenceHash(scope.messageKey, codeHash),
  ].join(SEPARATOR);
}

/** The block's part of its key, which the run's terminal name carries. */
export function fenceHashOfKey(key: string): string {
  return key.slice(key.lastIndexOf(SEPARATOR) + 1);
}
