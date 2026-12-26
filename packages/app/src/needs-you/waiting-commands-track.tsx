import { memo, useMemo, type ReactElement } from "react";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { ComposerTrackPill } from "@/composer/tracks";
import { ComposerTrackScroll } from "@/composer/track-scroll";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { commandName, pendingCommands } from "./command-steps";
import { listChatWaitingCommandTodos } from "./model";
import { OwnerTodoRowView } from "./owner-todos";

const EMPTY_TODOS: readonly AgentOwnerTodo[] = [];

/**
 * "Waiting on you: install the updated broker" beside the questions bar (owner decision Q577): the
 * chat's to-dos that name a command, the ones that turn its dot the command colour. Its panel holds
 * the same rows as "Your to-dos" on Needs you.
 * See docs/owner-todos.md.
 */
export const WaitingCommandsTrack = memo(function WaitingCommandsTrack({
  serverId,
  workspaceId,
  agentId,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const hostWaitsOnCommands = useSessionStore((state) =>
    hostSupportsFeature(state.sessions[serverId]?.serverInfo, "ownerTodoCommands"),
  );
  const workspace = useSessionStore((state) =>
    state.sessions[serverId]?.workspaces.get(workspaceId),
  );
  const todos = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.ownerTodos ?? EMPTY_TODOS;
  });
  const cwd = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return (session?.agents.get(agentId) ?? session?.agentDetails.get(agentId))?.cwd;
  });
  const rows = useMemo(
    () =>
      listChatWaitingCommandTodos({
        serverId,
        workspaceId,
        agentId,
        hostWaitsOnCommands,
        workspace,
        agent: { cwd, ownerTodos: todos },
      }),
    [agentId, cwd, hostWaitsOnCommands, serverId, todos, workspace, workspaceId],
  );
  const commands = useMemo(() => pendingCommands(rows.map((row) => row.todo)), [rows]);

  if (commands.length === 0) return null;
  const name = commandName(commands[0]);
  const text = t("needsYou.todos.waitingPill", { commands: name });
  const moreCount = commands.length - 1;
  const more = moreCount > 0 ? t("needsYou.todos.more", { total: moreCount }) : undefined;
  // The mark already says that a command waits; what it does is what tells it from the last one.
  const shared = { text: name, suffix: moreCount > 0 ? `+${moreCount}` : undefined };
  return (
    <ComposerTrackPill
      segments={[{ bucket: "needs_command", text, suffix: more, shared }]}
      panelTitle={t("needsYou.todos.waitingTitle")}
      panelStatus={null}
      testID="waiting-commands-pill"
      accessibilityLabel={more ? `${text} ${more}` : text}
      roomy
      ownScroll
    >
      <ComposerTrackScroll contentStyle={waitingPanelStyles.panel} testID="waiting-commands-panel">
        {rows.map((row) => (
          <OwnerTodoRowView key={row.key} row={row} inChat />
        ))}
      </ComposerTrackScroll>
    </ComposerTrackPill>
  );
});

export const waitingPanelStyles = StyleSheet.create((theme) => ({
  // Level with the panel's heading.
  panel: {
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
}));
