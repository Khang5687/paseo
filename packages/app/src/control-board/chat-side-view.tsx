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

const COMPOSER: EmbeddedComposer = { inputMode: "chat", placeholder: undefined };
const CHANGES: WorkspaceTabTarget = { kind: "working_diff" };
/** The board already clears the bars and the notch around this half. */
const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const DETAIL_FOCUS = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });
const noop = () => {};

function markUpOnStage(stage: string): ReactNode {
  return <MarkUpHost stage={stage} />;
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
  const { serverId, workspaceId, agentId } = target;
  const headRef = useRef<View>(null);
  const handleHeadLayout = useCallback(() => {
    headRef.current?.measureInWindow((_x, y, _width, height) => onHeadBottom?.(y + height));
  }, [onHeadBottom]);
  useEffect(() => () => onHeadBottom?.(null), [onHeadBottom]);
  // What the chat opened, newest last: a file opened from the changes goes back to the changes.
  const [details, setDetails] = useState<readonly WorkspaceTabTarget[]>([]);
  const detail = details.at(-1) ?? null;
  const closeDetail = useCallback(() => setDetails((open) => open.slice(0, -1)), []);
  const openDetail = useCallback((next: WorkspaceTabTarget) => {
    if (next.kind !== "file" && next.kind !== "working_diff") return;
    setDetails((open) =>
      open.at(-1)?.kind === next.kind ? [...open.slice(0, -1), next] : [...open, next],
    );
  }, []);
  const openFile = useCallback(
    (request: WorkspaceFileOpenRequest) =>
      openDetail(createWorkspaceFileTabTarget(request.location)),
    [openDetail],
  );
  useAndroidBack(detail !== null && !covered, closeDetail);

  const diffStat = useWorkspace(serverId, workspaceId)?.diffStat;
  const changed = Boolean(diffStat && (diffStat.additions > 0 || diffStat.deletions > 0));
  const showChanges = useCallback(() => openDetail(CHANGES), [openDetail]);
  const handleFullChat = useCallback(
    () => openFullChat({ serverId, workspaceId }),
    [serverId, workspaceId],
  );

  return (
    <View style={styles.side} testID="board-chat-side">
      <View ref={headRef} onLayout={handleHeadLayout} style={styles.head}>
        {detail ? (
          <>
            <Key
              label={t("board.backToChat")}
              small
              onPress={closeDetail}
              testID="board-chat-detail-back"
            />
            <Text style={styles.title} numberOfLines={1}>
              {detail.kind === "file" ? detail.path.split("/").at(-1) : t("board.changes")}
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
            {changed ? (
              <Key
                label={t("board.changes")}
                small
                onPress={showChanges}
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
          tone="dark"
          onPress={closeBoardChat}
          testID="board-chat-close"
        />
      </View>
      <View style={styles.body}>
        <SafeAreaInsetsContext.Provider value={NO_INSETS}>
          <KeyboardStillRegion>
            <PictureStage overlay={markUpOnStage}>
              <AgentEmbed
                serverId={serverId}
                agentId={agentId}
                composer={COMPOSER}
                readsAgent={false}
                onOpenFile={openFile}
                testID="board-chat-embed"
              />
              {detail ? (
                <View style={styles.detail} testID="board-chat-detail">
                  <ChatDetail
                    key={details.length}
                    serverId={serverId}
                    workspaceId={workspaceId}
                    target={detail}
                    onOpen={openDetail}
                    onOpenFile={openFile}
                    onClose={closeDetail}
                  />
                </View>
              ) : null}
            </PictureStage>
          </KeyboardStillRegion>
        </SafeAreaInsetsContext.Provider>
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
    fontSize: 15,
    fontWeight: "600",
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    borderTopWidth: 1,
    borderTopColor: BOARD.panelBorder,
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
