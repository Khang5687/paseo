import { memo, useMemo, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { ComposerTrackPill } from "@/composer/tracks";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { listChatWaitingCommandTodos, waitingCommandLabels } from "./model";
import { OwnerTodoRowView } from "./owner-todos";

const EMPTY_TODOS: readonly AgentOwnerTodo[] = [];

/**
 * "Waiting on you: C35" beside the questions bar (owner decision Q577): the chat's to-dos that
 * name a command, the ones that turn its dot the command colour. Its panel holds the same rows as
 * "Your to-dos" on Needs you, with Run and Done; a clean Run or Done takes the row away on every
 * device.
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
  const labels = useMemo(() => waitingCommandLabels(rows).join(" · "), [rows]);

  if (rows.length === 0) return null;
  const text = t("needsYou.todos.waitingPill", { commands: labels });
  return (
    <ComposerTrackPill
      segments={[{ bucket: "needs_command", text }]}
      panelTitle={t("needsYou.todos.waitingTitle")}
      panelStatus={labels}
      testID="waiting-commands-pill"
      accessibilityLabel={text}
    >
      <View style={styles.panel} testID="waiting-commands-panel">
        {rows.map((row) => (
          <OwnerTodoRowView key={row.key} row={row} inChat />
        ))}
      </View>
    </ComposerTrackPill>
  );
});

const styles = StyleSheet.create((theme) => ({
  panel: {
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[2],
  },
}));
