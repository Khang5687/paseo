import { useCallback, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import FileDiff from "lucide-react-native/icons/file-diff";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import { afterTyping } from "../answer-typing";
import { BOARD } from "../board-colors";
import { mountKey } from "../chat-layout";
import type { BoardChatTarget } from "../chat-side";
import { BoardConversation, COMPOSER, type ChatDetails } from "../chat-side-view";
import { Key, KEY_ARROW } from "../keycap";
import { openFullChat } from "../open";
import { ProjectLink } from "../view-parts";
import { HeadTimeWords, HeadWords, WideHead } from "./head";

// The chat on the right of the wide board: its head, over the street's lower edge, and its
// conversation, with the answer box under it.

/** The chat the right side shows. */
export interface ShownChat {
  serverId: string;
  workspaceId: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
}

const CHANGES_ICON = <FileDiff size={19} color={BOARD.keyInk} />;
const FULL_ICON = <Maximize2 size={19} color={BOARD.keyInk} />;

export function ChatHead({
  chat,
  hostLabel,
  time,
  details,
  overStreet,
  windowWidth,
  narrow,
  onNext,
  onBottom,
}: {
  chat: ShownChat;
  hostLabel: string;
  /** How long it waits, works, or is done. */
  time: { state: "waiting" | "working" | "finished" | "failed"; since: number } | null;
  details: ChatDetails;
  overStreet: boolean;
  windowWidth: number;
  narrow: boolean;
  /** Null while no other chat needs him, or the box offers it. */
  onNext: (() => void) | null;
  onBottom?: (bottom: number | null) => void;
}): ReactElement {
  const { t } = useTranslation();
  const { serverId, workspaceId } = chat;
  const handleFull = useCallback(
    () => afterTyping(() => openFullChat({ serverId, workspaceId })),
    [serverId, workspaceId],
  );
  const sub = (
    <>
      <ProjectLink
        serverId={serverId}
        projectId={chat.projectId}
        name={chat.projectName}
        textStyle={styles.project}
        compact
        testID="board-crumb-project"
      />
      <HeadWords>{chat.projectName ? `·  ${hostLabel}` : hostLabel}</HeadWords>
      {time ? <HeadTimeWords state={time.state} since={time.since} /> : null}
    </>
  );
  if (details.detail) {
    return (
      <WideHead
        title={details.title ?? ""}
        overStreet={overStreet}
        windowWidth={windowWidth}
        onBottom={onBottom}
      >
        <Key
          label={t("board.backToChat")}
          small
          onPress={details.close}
          testID="board-chat-detail-back"
        />
      </WideHead>
    );
  }
  return (
    <WideHead
      title={chat.title}
      titleTestID="board-chat-side-title"
      sub={sub}
      overStreet={overStreet}
      windowWidth={windowWidth}
      onBottom={onBottom}
    >
      {details.showChanges ? (
        <Key
          label={t("board.changes")}
          icon={narrow ? CHANGES_ICON : undefined}
          small
          onPress={details.showChanges}
          testID="board-chat-changes"
        />
      ) : null}
      <Key
        label={t("board.fullChat")}
        accessibilityLabel={t("board.fullChatLabel")}
        icon={narrow ? FULL_ICON : undefined}
        small
        onPress={handleFull}
        testID="board-chat-full"
      />
      {onNext ? (
        <Key
          label={t("board.nextChat")}
          small
          trailing={KEY_ARROW}
          onPress={onNext}
          testID="board-next-chat"
        />
      ) : null}
    </WideHead>
  );
}

/** The conversation, then the answer box, which never leaves the screen. */
export function ChatBody({
  target,
  details,
  composes,
  children,
}: {
  target: BoardChatTarget | null;
  details: ChatDetails;
  composes: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <View style={styles.body}>
      <View style={styles.conversation}>
        {target ? (
          <BoardConversation
            key={mountKey(target)}
            target={target}
            details={details}
            composer={composes ? COMPOSER : null}
            timelineOnly
          />
        ) : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  project: {
    color: "#c9c9d3",
    fontSize: 13.5,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  // It gives way to the box, down to nothing while he types.
  conversation: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflow: "hidden",
  },
});
