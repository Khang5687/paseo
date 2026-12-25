import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { SafeAreaInsetsContext, type EdgeInsets } from "react-native-safe-area-context";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { EmbeddedComposer } from "@/agent-embed";
import { useEmbedSurfaceActive } from "@/agent-embed/focus";
import { useChatFindShortcutOutsideShell } from "@/agent-stream/chat-find/shortcut-outside-shell";
import { PictureStage, useAndroidBack } from "@/components/picture-stage";
import { KeyboardStillRegion } from "@/keyboard/shift";
import { MarkUpHost } from "@/markup/host";
import { createLazyPanel } from "@/panels/lazy-panel";
import {
  createPaneFocusContextValue,
  PaneFocusProvider,
  PaneProvider,
  type PaneContextValue,
} from "@/panels/pane-context";
import { useWorkspace } from "@/stores/session-store-hooks";
import { createWorkspaceFileTabTarget, type WorkspaceFileOpenRequest } from "@/workspace/file-open";
import { workspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { BOARD } from "./board-colors";
import type { BoardChatTarget } from "./chat-side";
import { Key } from "./keycap";
import { openFullChat } from "./open";
import { Engraved } from "./parts";
import { closeBoardChat } from "./place-store";
import { boardText } from "./text-size";

// The chat side (docs/control-board.md, "Chat beside the question"): the app's own conversation
// and composer, with everything it opens (pictures, files, code changes) kept inside this half.

const LOADING = (
  // Literal colors: it draws before any theme-aware child, on the board's own dark.
  <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
    <ActivityIndicator color="#8d8d97" />
  </View>
);

const AgentEmbed = createLazyPanel(async () => (await import("@/agent-embed")).AgentEmbed, LOADING);
const ChangesDetail = createLazyPanel(
  async () => (await import("@/panels/diff-panel-content")).ChangesPanel,
  LOADING,
);
const FileDetail = createLazyPanel(
  async () => (await import("@/panels/file-panel")).filePanelRegistration.component,
  LOADING,
);

export const COMPOSER: EmbeddedComposer = { inputMode: "chat", placeholder: undefined };
const CHANGES: WorkspaceTabTarget = { kind: "working_diff" };
/** The board already clears the bars and the notch around this half. */
const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const DETAIL_FOCUS = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });
const noop = () => {};

function markUpOnStage(stage: string): ReactNode {
  return <MarkUpHost stage={stage} />;
}

/** What a chat opened over itself (a file, its changes), and its way to both. */
export interface ChatDetails {
  /** The one on top; null while the conversation shows. */
  detail: WorkspaceTabTarget | null;
  /** Its name, for the head. */
  title: string | null;
  count: number;
  open: (target: WorkspaceTabTarget) => void;
  openFile: (request: WorkspaceFileOpenRequest) => void;
  close: () => void;
  /** Opens the workspace's changes; null while there are none. */
  showChanges: (() => void) | null;
}

const NO_DETAILS: readonly WorkspaceTabTarget[] = [];

/** `chatKey` names the chat the details are of: they are gone once another one shows. */
export function useChatDetails(
  target: Pick<BoardChatTarget, "serverId" | "workspaceId"> | null,
  chatKey: string,
  /** Something lies over the chat, so Back is not the detail's. */
  covered: boolean,
): ChatDetails {
  const { t } = useTranslation();
  // What the chat opened, newest last: a file opened from the changes goes back to the changes.
  const [opened, setOpened] = useState({ chatKey, details: NO_DETAILS });
  const details = opened.chatKey === chatKey ? opened.details : NO_DETAILS;
  const change = useCallback(
    (next: (open: readonly WorkspaceTabTarget[]) => readonly WorkspaceTabTarget[]) =>
      setOpened((current) => ({
        chatKey,
        details: next(current.chatKey === chatKey ? current.details : NO_DETAILS),
      })),
    [chatKey],
  );
  const detail = details.at(-1) ?? null;
  const close = useCallback(() => change((open) => open.slice(0, -1)), [change]);
  const open = useCallback(
    (next: WorkspaceTabTarget) => {
      if (next.kind !== "file" && next.kind !== "working_diff") return;
      change((current) =>
        current.at(-1)?.kind === next.kind ? [...current.slice(0, -1), next] : [...current, next],
      );
    },
    [change],
  );
  const openFile = useCallback(
    (request: WorkspaceFileOpenRequest) => open(createWorkspaceFileTabTarget(request.location)),
    [open],
  );
  useAndroidBack(detail !== null && !covered, close);
  const diffStat = useWorkspace(target?.serverId ?? "", target?.workspaceId ?? "")?.diffStat;
  const changed = Boolean(diffStat && (diffStat.additions > 0 || diffStat.deletions > 0));
  const showChanges = useCallback(() => open(CHANGES), [open]);
  let title: string | null = null;
  if (detail) {
    title = detail.kind === "file" ? (detail.path.split("/").at(-1) ?? "") : t("board.changes");
  }
  return {
    detail,
    title,
    count: details.length,
    open,
    openFile,
    close,
    showChanges: changed ? showChanges : null,
  };
}

/** The app's own conversation, with what it opens (pictures, files, changes) kept inside it. */
export function BoardConversation({
  target,
  details,
  composer = COMPOSER,
  timelineOnly = false,
}: {
  target: BoardChatTarget;
  details: ChatDetails;
  /** Null while the board's own keys answer the chat. */
  composer?: EmbeddedComposer | null;
  /** The board shows the chat's asks and its name itself. */
  timelineOnly?: boolean;
}): ReactElement {
  const { serverId, workspaceId, agentId } = target;
  // A file opened over the chat has its own find.
  useChatFindShortcutOutsideShell(useEmbedSurfaceActive() && details.detail === null);
  return (
    <View style={styles.conversation}>
      <SafeAreaInsetsContext.Provider value={NO_INSETS}>
        <KeyboardStillRegion>
          <PictureStage overlay={markUpOnStage}>
            <AgentEmbed
              serverId={serverId}
              agentId={agentId}
              composer={composer}
              readsAgent={false}
              timelineOnly={timelineOnly}
              onOpenFile={details.openFile}
              testID="board-chat-embed"
            />
            {details.detail ? (
              <View style={styles.detail} testID="board-chat-detail">
                <ChatDetail
                  key={details.count}
                  serverId={serverId}
                  workspaceId={workspaceId}
                  target={details.detail}
                  onOpen={details.open}
                  onOpenFile={details.openFile}
                  onClose={details.close}
                />
              </View>
            ) : null}
          </PictureStage>
        </KeyboardStillRegion>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}

/** Mount it with a key per chat: what one chat opened never shows over the next one. */
export function BoardChatSide({
  target,
  onHeadBottom,
  covered = false,
}: {
  target: BoardChatTarget;
  /** The window y its head ends at, for app toasts; null once it is gone. Omit when the
   *  question's head is the one toasts must clear. */
  onHeadBottom?: (bottom: number | null) => void;
  /** The phone's question is pulled up over it, so Back belongs to the question. */
  covered?: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const { serverId, workspaceId } = target;
  const headRef = useRef<View>(null);
  const handleHeadLayout = useCallback(() => {
    headRef.current?.measureInWindow((_x, y, _width, height) => onHeadBottom?.(y + height));
  }, [onHeadBottom]);
  useEffect(() => () => onHeadBottom?.(null), [onHeadBottom]);
  const details = useChatDetails(target, "", covered);
  const handleFullChat = useCallback(
    () => openFullChat({ serverId, workspaceId }),
    [serverId, workspaceId],
  );

  return (
    <View style={styles.side} testID="board-chat-side">
      <View ref={headRef} onLayout={handleHeadLayout} style={styles.head}>
        {details.detail ? (
          <>
            <Key
              label={t("board.backToChat")}
              small
              onPress={details.close}
              testID="board-chat-detail-back"
            />
            <Text style={styles.title} numberOfLines={1}>
              {details.title}
            </Text>
          </>
        ) : (
          <>
            <View style={styles.titleBox}>
              <Engraved>{t("board.chatSide")}</Engraved>
              <Text style={styles.title} numberOfLines={1} testID="board-chat-side-title">
                {target.title}
              </Text>
            </View>
            {details.showChanges ? (
              <Key
                label={t("board.changes")}
                small
                onPress={details.showChanges}
                testID="board-chat-changes"
              />
            ) : null}
            <Key
              label={t("board.fullChat")}
              accessibilityLabel={t("board.fullChatLabel")}
              small
              onPress={handleFullChat}
              testID="board-chat-full"
            />
          </>
        )}
        <Key
          label={t("board.close")}
          accessibilityLabel={t("board.closeChat")}
          small
          tone="quiet"
          onPress={closeBoardChat}
          testID="board-chat-close"
        />
      </View>
      <View style={styles.body}>
        <BoardConversation target={target} details={details} />
      </View>
    </View>
  );
}

/** The app's own file or changes panel, as a lone tab over the chat. */
function ChatDetail({
  serverId,
  workspaceId,
  target,
  onOpen,
  onOpenFile,
  onClose,
}: {
  serverId: string;
  workspaceId: string;
  target: WorkspaceTabTarget;
  onOpen: (target: WorkspaceTabTarget) => void;
  onOpenFile: (request: WorkspaceFileOpenRequest) => void;
  onClose: () => void;
}): ReactElement {
  const [state, setState] = useState<JsonValue | undefined>(undefined);
  const pane = useMemo<PaneContextValue>(
    () => ({
      workspace: workspaceRef(serverId, workspaceId),
      host: "main",
      tabId: `board-chat:${serverId}:${workspaceId}:${target.kind}`,
      paneId: null,
      commands: {
        openTab: onOpen,
        openPreferredTarget: onOpen,
        closeCurrentTab: onClose,
        retargetCurrentTab: onOpen,
        setCurrentTabState: setState,
        openFileInWorkspace: onOpenFile,
        openImportSheet: noop,
      },
    }),
    [onClose, onOpen, onOpenFile, serverId, target.kind, workspaceId],
  );
  return (
    <PaneProvider value={pane} target={target} state={state}>
      <PaneFocusProvider value={DETAIL_FOCUS}>
        {target.kind === "file" ? <FileDetail /> : <ChangesDetail />}
      </PaneFocusProvider>
    </PaneProvider>
  );
}

const styles = StyleSheet.create((theme) => ({
  side: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 60,
    paddingVertical: 8,
    paddingLeft: 16,
    paddingRight: 12,
  },
  titleBox: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: BOARD.text,
    fontSize: boardText(theme, 15),
    fontWeight: "600",
  },
  body: {
    flex: 1,
    minHeight: 0,
    borderTopWidth: 1,
    borderTopColor: BOARD.panelBorder,
  },
  conversation: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: theme.colors.surface0,
  },
  detail: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.surface0,
  },
}));
