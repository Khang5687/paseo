import { useCallback, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { router } from "expo-router";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { SidebarProjectEntry } from "@/hooks/sidebar-workspaces-view-model";
import type { NeedsYouChat } from "@/needs-you/model";
import { useOpenProjectPage } from "@/project-page/open";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { BOARD } from "./board-colors";
import { Key } from "./keycap";
import type { WorkingChat } from "./model";
import { openFullChat } from "./open";
import { ElapsedReadout, Engraved, HostChip, Lamp, type LampTone } from "./parts";
import { focusBoardChat } from "./place-store";
import type { BoardProjectChats } from "./projects";
import { ReadyRow } from "./ready-view";
import { BigViewHead, KeptScrollView } from "./view-parts";
import { boardText } from "./text-size";

// A project in the big area (docs/control-board.md): its chats in four groups (need you, working,
// finished, failed), New chat in that project, and the project page. Rows here act as they do in
// their own lists: a waiting chat comes into the round, a READY row keeps Reply, Open, Mark read.

function Group({
  title,
  tone,
  count,
  testID,
  children,
}: {
  title: string;
  tone: LampTone;
  count: number;
  testID: string;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.group} testID={testID}>
      <View style={styles.groupHead}>
        <Lamp on={count > 0} tone={tone} small />
        <Engraved>{title}</Engraved>
        <Text style={styles.groupCount}>{count}</Text>
      </View>
      {count > 0 ? children : <Text style={styles.none}>{t("board.noneHere")}</Text>}
    </View>
  );
}

function ChatRow({
  title,
  hostLabel,
  since,
  tone,
  onPress,
  testID,
}: {
  title: string;
  hostLabel: string;
  since: number | null;
  tone: "ask" | "green";
  onPress: () => void;
  testID: string;
}): ReactElement {
  return (
    <PressHighlight
      onPress={onPress}
      accessibilityRole="button"
      testID={testID}
      style={styles.row}
      highlightStyle={styles.rowPressed}
    >
      <View style={styles.rowText}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <HostChip label={hostLabel} small />
      </View>
      {since === null ? null : (
        <ElapsedReadout since={since} tone={tone} textStyle={styles.timer} />
      )}
    </PressHighlight>
  );
}

function NeedYouRow({ chat, hostLabel }: { chat: NeedsYouChat; hostLabel: string }) {
  const handlePress = useCallback(() => focusBoardChat(chat.key), [chat.key]);
  return (
    <ChatRow
      title={chat.title}
      hostLabel={hostLabel}
      since={chat.waitingSince}
      tone="ask"
      onPress={handlePress}
      testID={`board-project-chat-${chat.workspaceId}`}
    />
  );
}

function WorkingRow({ chat, hostLabel }: { chat: WorkingChat; hostLabel: string }) {
  const handlePress = useCallback(
    () => openFullChat({ serverId: chat.serverId, workspaceId: chat.workspaceId }),
    [chat.serverId, chat.workspaceId],
  );
  return (
    <ChatRow
      title={chat.title}
      hostLabel={hostLabel}
      since={chat.runningSince}
      tone="green"
      onPress={handlePress}
      testID={`board-project-chat-${chat.workspaceId}`}
    />
  );
}

function ProjectKeys({ project }: { project: SidebarProjectEntry }): ReactElement {
  const { t } = useTranslation();
  const openPage = useOpenProjectPage(project.viewKey);
  const host = project.hosts[0];
  const handleNewChat = useCallback(() => {
    router.push(
      buildNewWorkspaceRoute(
        host
          ? {
              serverId: host.serverId,
              projectId: host.projectId,
              sourceDirectory: host.iconWorkingDir,
            }
          : {},
      ),
    );
  }, [host]);
  return (
    <View style={styles.keys}>
      <Key
        label={t("board.newChatHere")}
        small
        onPress={handleNewChat}
        testID="board-project-new-chat"
      />
      <Key label={t("board.projectPage")} small onPress={openPage} testID="board-project-page" />
    </View>
  );
}

export function ProjectView({
  project,
  groups,
  hostLabels,
  phone,
  onClose,
}: {
  project: SidebarProjectEntry | null;
  groups: BoardProjectChats;
  hostLabels: ReadonlyMap<string, string>;
  phone: boolean;
  /** Null on the wide board, whose head has Close. */
  onClose: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const label = (serverId: string) => hostLabels.get(serverId) ?? serverId;
  if (!project) {
    return (
      <View style={styles.viewPhone} testID="board-project">
        <BigViewHead title={t("board.project")} onClose={onClose} />
        <Text style={styles.none}>{t("board.projectGone")}</Text>
      </View>
    );
  }
  const body = (
    <>
      <Group
        title={t("board.needYou")}
        tone="ask"
        count={groups.needYou.length}
        testID="board-project-need-you"
      >
        {groups.needYou.map((chat) => (
          <NeedYouRow key={chat.key} chat={chat} hostLabel={label(chat.serverId)} />
        ))}
      </Group>
      <Group
        title={t("board.working")}
        tone="green"
        count={groups.working.length}
        testID="board-project-working"
      >
        {groups.working.map((chat) => (
          <WorkingRow key={chat.key} chat={chat} hostLabel={label(chat.serverId)} />
        ))}
      </Group>
      <Group
        title={t("board.finished")}
        tone="green"
        count={groups.finished.length}
        testID="board-project-finished"
      >
        {groups.finished.map((chat) => (
          <ReadyRow key={chat.key} chat={chat} hostLabel={label(chat.serverId)} />
        ))}
      </Group>
      <Group
        title={t("board.failed")}
        tone="red"
        count={groups.failed.length}
        testID="board-project-failed"
      >
        {groups.failed.map((chat) => (
          <ReadyRow key={chat.key} chat={chat} hostLabel={label(chat.serverId)} />
        ))}
      </Group>
    </>
  );
  return (
    <View style={phone ? styles.viewPhone : styles.view} testID="board-project">
      <BigViewHead title={t("board.project")} onClose={onClose} />
      <Text style={styles.name} numberOfLines={2} testID="board-project-name">
        {project.projectName}
      </Text>
      <ProjectKeys project={project} />
      {phone ? (
        <View style={styles.groups}>{body}</View>
      ) : (
        <KeptScrollView
          area={`project:${project.viewKey}`}
          style={styles.scroll}
          contentStyle={styles.groups}
        >
          {body}
        </KeptScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  view: {
    flex: 1,
    minHeight: 0,
    gap: 12,
  },
  viewPhone: {
    gap: 12,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  name: {
    color: "#ffffff",
    fontSize: boardText(theme, 22),
    fontWeight: "700",
    paddingHorizontal: 6,
  },
  keys: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    paddingHorizontal: 6,
  },
  groups: {
    gap: 16,
    paddingBottom: 8,
  },
  group: {
    gap: 8,
  },
  groupHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 6,
  },
  groupCount: {
    color: "#e6e6ee",
    fontSize: boardText(theme, 12.5),
  },
  none: {
    color: BOARD.muted,
    fontSize: boardText(theme, 13.5),
    paddingHorizontal: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 52,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BOARD.rowBorder,
    backgroundColor: BOARD.row,
  },
  rowPressed: {
    backgroundColor: "#16161b",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rowTitle: {
    flexShrink: 1,
    color: BOARD.text,
    fontSize: boardText(theme, 15),
    fontWeight: "500",
  },
  timer: {
    fontSize: boardText(theme, 13),
  },
}));
