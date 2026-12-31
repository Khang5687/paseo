import { usePromptLanguage } from "@/agent-commands";
import { findInlineRefTokens } from "@/composer/attachments/inline-refs";
import { MessageWaitLine } from "@/composer/outbox/message-wait";
import { AppearanceText } from "@/appearance/text";
import { useDisclosureHold } from "@/agent-stream/disclosure";
import {
  MessageAuthor,
  MessagePreview,
  MessageRelay,
  MessageSender,
} from "@/components/user-message";
import { TodoRunOutput } from "@/components/user-message/todo-run-output";
import { splitTodoRunResults } from "@getpaseo/protocol/owner-todo-commands";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useUserMessageFiles } from "@/attachments/use-user-message-files";
import type { AttachmentMetadata } from "@/attachments/types";
import { AssistantForkMenu, type AssistantForkTarget } from "@/components/assistant-fork-menu";
import { TurnMetricsButton } from "@/components/turn-metrics";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import { PinChecklist } from "@/markup/pin-checklist";
import { CompactMessageAttachments } from "@/components/message-attachments";
import { MessageNoteControls } from "@/chat-notes/add-note-button";
import { useMessageHasWaitingNote } from "@/chat-notes/context";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { ReplyPicturesProvider } from "@/markup/reply-pictures";
import { MarkdownBlockStack } from "@/components/markdown/block-stack";
import { splitQuestionLines } from "@/questions/question-lines";
import { useQuestionTap } from "@/questions/use-question-tap";
import { MarkdownTextPressContext } from "@/components/markdown/text-press";
import { AnsweredQuestionLine } from "@/questions/answered-line";
import { HeldQuestionLines, HeldQuestionsContext, HeldQuestionTag } from "@/questions/held-line";
import { WithdrawnQuestionLines } from "@/questions/withdrawn-line";
import { ElsewhereQuestionLine, ElsewhereQuestionsContext } from "@/questions/elsewhere-line";
import { useHostFeature } from "@/runtime/host-features";
import {
  hasRewindCapabilities,
  isRewindableMessage,
  UserMessageRewindMenu,
} from "@/components/rewind";
import {
  selectSentMessageImages,
  useSentMessageImagesStore,
} from "@/stores/sent-message-images-store";
import { TaskListRow } from "@/components/task-list-row";
import { Button } from "@/components/ui/button";
import { MESSAGE_ACTION_SLOP, messageActionGap, useTouchSlop } from "@/components/ui/touch-slop";
import { useIsCompactFormFactor } from "@/constants/layout";
import { MESSAGE_TEXT_DATASET } from "@/constants/message-text";
import { isNative, isWeb } from "@/constants/platform";
import { FilePathMenu, useFilePathMenuPaths } from "@/file-path-menu/menu";
import {
  useMeasuredWidth,
  type MeasuredWidth,
  type MeasuredWidthReader,
} from "@/hooks/use-measured-width";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { type LiveReplies, useReplyNow } from "@/agent-stream/live-head";
import { isTextRevealPacingSupported } from "@/agent-stream/text-reveal";
import { type LiveText, useRevealedText, type MarkdownPhase } from "@/hooks/use-revealed-text";
import { PromptText } from "@/rich-text";
import { CONTENT_LINE_RATIO, ICON_SIZE, type Theme } from "@/styles/theme";
import { LabelShimmer, useLabelMeasurements } from "@/components/label-shimmer";
import type { QualifierPaint, RenderQualifier } from "@/components/row-qualifier";
import type {
  DaemonUploadedImageAttachment,
  ResolvedAuthor,
  TaskActivity,
  TodoEntry,
  UserMessageImageAttachment,
} from "@/types/stream";
import { setAssistantMessageHeight } from "@/utils/assistant-message-height-estimate";
import { findMarkStyle, findTextMarks } from "@/utils/text-mark";
import type { ChatFindMark } from "@/agent-stream/chat-find/types";
import { isRenderProfileEnabled } from "@/utils/render-profiler";
import { writeMarkdownToRichClipboard } from "@/utils/rich-clipboard";
import { getDefaultMarkdownClipboardEnvironment } from "@/utils/rich-clipboard-default-environment";
import { formatDuration, formatMessageTimestamp } from "@/utils/time";
import { useToolCallExpanded } from "@/tool-calls/expansion-context";
import { useToolCallPresentation } from "@/tool-calls/use-tool-call-presentation";
import { useIsReallyRunning } from "@/tool-calls/running-context";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { AgentMessage, OwnerRelay } from "@getpaseo/protocol/agent-message";
import type {
  AgentCapabilityFlags,
  AgentMetric,
  AgentProvider,
  ProviderSwitchContextSummary,
  ToolCallDetail,
  UserMessageAttachmentFile,
  McpToolIdentity,
} from "@getpaseo/protocol/agent-types";
import type { AgentAttachment } from "@getpaseo/protocol/messages";
import ArrowRightLeft from "lucide-react-native/icons/arrow-right-left";
import Check from "lucide-react-native/icons/check";
import CheckSquare from "lucide-react-native/icons/square-check-big";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import CircleDot from "lucide-react-native/icons/circle-dot";
import Copy from "lucide-react-native/icons/copy";
import FileSymlink from "lucide-react-native/icons/file-symlink";
import Info from "lucide-react-native/icons/info";
import MicVocal from "lucide-react-native/icons/mic-vocal";
import Plus from "lucide-react-native/icons/plus";
import TriangleAlertIcon from "lucide-react-native/icons/triangle-alert";
import XCircle from "lucide-react-native/icons/circle-x";
import type { ComponentType, ReactNode } from "react";
import * as React from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  Pressable,
  StyleProp,
  Text,
  View,
  ViewStyle,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type TextStyle,
} from "react-native";
import { textLine } from "@/styles/text-line";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { capAssistantMessageForRender } from "./assistant-message-render-limit";
import { getTurnDurationLabel } from "./assistant-turn-footer-label";
import { PlanCard } from "./plan-card";
import { ToolCallDetailsContent } from "./tool-call-details";
import { useToolCallSheet } from "./tool-call-sheet";
export type { InlinePathTarget } from "@/assistant-file-links";
export type { AssistantForkTarget };

interface UserMessageProps {
  /** The timeline item's id, which keeps the message's expanded state. */
  itemId: string;
  sender?: AgentMessage["sender"];
  /** The owner's ask, passed on by a hidden chat: reads as the owner's message, with a line under it. */
  ownerRelay?: OwnerRelay;
  /**
   * Names the human who wrote the prompt above its bubble; null when the thread is solo. Pass the
   * same object for the same author, so a row that did not change stays memoized.
   */
  author?: ResolvedAuthor | null;
  serverId?: string;
  agentId?: string;
  messageId?: string;
  clientMessageId?: string;
  message: string;
  /** Words a search result jumped to, marked until the mark fades (native). */
  findMark?: ChatFindMark | null;
  images?: UserMessageImageAttachment[];
  attachments?: AgentAttachment[];
  /** Files the host saved for the message, named by its `[Image #N]`/`[File #N]` labels. */
  attachmentFiles?: UserMessageAttachmentFile[];
  timestamp: number;
  capabilities?: AgentCapabilityFlags;
  client?: DaemonClient | null;
  isFirstInGroup?: boolean;
  isLastInGroup?: boolean;
  isPending?: boolean;
  disableOuterSpacing?: boolean;
}

const MessageOuterSpacingContext = createContext(false);

export function MessageOuterSpacingProvider({
  disableOuterSpacing,
  children,
}: {
  disableOuterSpacing: boolean;
  children: ReactNode;
}) {
  return (
    <MessageOuterSpacingContext.Provider value={disableOuterSpacing}>
      {children}
    </MessageOuterSpacingContext.Provider>
  );
}

function useDisableOuterSpacing(disableOuterSpacing: boolean | undefined) {
  const contextValue = useContext(MessageOuterSpacingContext);
  return disableOuterSpacing ?? contextValue;
}

const ThemedMicVocal = withUnistyles(MicVocal);
const ThemedFileSymlinkIcon = withUnistyles(FileSymlink);
const ThemedTriangleAlertIcon = withUnistyles(TriangleAlertIcon);
const ThemedChevronRightIcon = withUnistyles(ChevronRight);
const ThemedChevronDownIcon = withUnistyles(ChevronDown);
const ThemedNotificationInfo = withUnistyles(Info);
const ThemedNotificationWarning = withUnistyles(TriangleAlertIcon);
const ThemedNotificationError = withUnistyles(XCircle);

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
const mutedForegroundColorMapping = (theme: Theme) => ({
  color: theme.colors.mutedForeground,
});
const destructiveColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });
const infoColorMapping = (theme: Theme) => ({ color: theme.colors.palette.blue[300] });
const warningColorMapping = (theme: Theme) => ({ color: theme.colors.palette.amber[500] });
const SCROLL_EDGE_EPSILON = 0.5;

// Font size for stream metadata (timestamps, durations, live elapsed timer).
// Lives between theme.fontSize.sm (12) and theme.fontSize.base (14); no token.
export const STREAM_METADATA_FONT_SIZE = 13;
type ScrollAxis = "x" | "y";

function getWheelEventElementTarget(event: WheelEvent, fallback: HTMLElement): HTMLElement {
  const { target } = event;
  if (target instanceof HTMLElement) {
    return target;
  }
  if (target instanceof Node && target.parentElement) {
    return target.parentElement;
  }
  return fallback;
}

function canElementScrollInDirection(
  element: HTMLElement,
  axis: ScrollAxis,
  delta: number,
): boolean {
  if (delta === 0) {
    return false;
  }

  const computedStyle = window.getComputedStyle(element);
  const overflow = axis === "x" ? computedStyle.overflowX : computedStyle.overflowY;
  const isScrollableOverflow =
    overflow === "auto" || overflow === "scroll" || overflow === "overlay";
  if (!isScrollableOverflow) {
    return false;
  }

  const scrollPosition = axis === "x" ? element.scrollLeft : element.scrollTop;
  const scrollSize =
    axis === "x"
      ? element.scrollWidth - element.clientWidth
      : element.scrollHeight - element.clientHeight;
  if (scrollSize <= SCROLL_EDGE_EPSILON) {
    return false;
  }

  if (delta > 0) {
    return scrollPosition < scrollSize - SCROLL_EDGE_EPSILON;
  }
  return scrollPosition > SCROLL_EDGE_EPSILON;
}

function canScrollInsideDetailFromTarget(
  detailRoot: HTMLElement,
  startElement: HTMLElement,
  axis: ScrollAxis,
  delta: number,
): boolean {
  if (delta === 0) {
    return false;
  }

  let current: HTMLElement | null = startElement;
  while (current) {
    if (canElementScrollInDirection(current, axis, delta)) {
      return true;
    }
    if (current === detailRoot) {
      break;
    }
    current = current.parentElement;
  }
  return false;
}

function shouldStopDetailWheelPropagation(detailRoot: HTMLElement, event: WheelEvent): boolean {
  const startElement = getWheelEventElementTarget(event, detailRoot);
  const verticalDelta = event.deltaY;
  let horizontalDelta: number;
  if (event.deltaX !== 0) horizontalDelta = event.deltaX;
  else if (event.shiftKey) horizontalDelta = event.deltaY;
  else horizontalDelta = 0;

  const hasVerticalIntent = Math.abs(verticalDelta) > SCROLL_EDGE_EPSILON;
  const hasHorizontalIntent = Math.abs(horizontalDelta) > SCROLL_EDGE_EPSILON;
  if (!hasVerticalIntent && !hasHorizontalIntent) {
    return false;
  }

  const canScrollVertically = hasVerticalIntent
    ? canScrollInsideDetailFromTarget(detailRoot, startElement, "y", verticalDelta)
    : false;
  const canScrollHorizontally = hasHorizontalIntent
    ? canScrollInsideDetailFromTarget(detailRoot, startElement, "x", horizontalDelta)
    : false;

  if (hasVerticalIntent && hasHorizontalIntent) {
    const isVerticalDominant = Math.abs(verticalDelta) >= Math.abs(horizontalDelta);
    return isVerticalDominant
      ? canScrollVertically || canScrollHorizontally
      : canScrollHorizontally || canScrollVertically;
  }

  if (hasVerticalIntent) {
    return canScrollVertically;
  }
  return canScrollHorizontally;
}

const userMessageStylesheet = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    justifyContent: "flex-end",
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  content: {
    alignItems: "flex-end",
    maxWidth: "100%",
    cursor: "auto",
  },
  containerSpacing: {
    marginBottom: theme.spacing[1],
  },
  containerFirstInGroup: {
    marginTop: theme.spacing[4],
  },
  containerLastInGroup: {
    marginBottom: theme.spacing[4],
  },
  bubble: {
    backgroundColor: theme.colors.surface3,
    borderRadius: theme.borderRadius["2xl"],
    borderTopRightRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[4],
    minWidth: 0,
    maxWidth: "100%",
    flexShrink: 1,
  },
  inlineRef: {
    color: theme.colors.statusSuccess,
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.sm,
  },
  findMark: (opacity: number) => findMarkStyle(theme.colors, opacity),
  // Measures the room a bubble's attachment line may take, which the bubble itself cannot say
  // because it hugs the line.
  attachmentLineRuler: {
    position: "absolute",
    left: theme.spacing[4],
    right: theme.spacing[4],
    height: 0,
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
    // Native keeps the font's own line height until the reader asks for more.
    ...(isWeb || theme.contentLineRatio !== CONTENT_LINE_RATIO
      ? { lineHeight: Math.round(theme.fontSize.content * theme.contentLineRatio) }
      : {}),
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  attachmentPreviewContainer: {
    flexDirection: "row",
  },
  imagePreviewSpacing: {
    marginBottom: theme.spacing[2],
  },
  copyButton: {
    alignSelf: "center",
    padding: theme.spacing[1],
    paddingTop: theme.spacing[1],
    marginTop: 0,
    marginRight: -theme.spacing[1],
  },
  trailingRow: {
    alignSelf: "flex-end",
    flexDirection: "row",
    alignItems: "center",
    minHeight: 24,
    gap: messageActionGap(theme),
    marginTop: theme.spacing[2],
  },
  trailingRowHidden: {
    opacity: 0,
  },
  trailingRowVisible: {
    opacity: 1,
  },
  timestampText: {
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
  },
}));

interface UserMessageAttachmentsProps {
  images: readonly UserMessageImageAttachment[];
  attachments: AgentAttachment[];
  hostFiles: readonly UserMessageAttachmentFile[];
  hasText: boolean;
  client?: DaemonClient | null;
  serverId?: string;
  room: MeasuredWidthReader;
}

/** What a user message carries: one line of chips, or a summary when they would not fit. */
function UserMessageAttachments({
  images,
  attachments,
  hostFiles,
  hasText,
  client,
  serverId,
  room,
}: UserMessageAttachmentsProps) {
  const style = useAttachmentPreviewStyle(hasText);
  if (images.length === 0 && attachments.length === 0 && hostFiles.length === 0) {
    return null;
  }
  return (
    <View style={style}>
      <CompactMessageAttachments
        images={images}
        attachments={attachments}
        hostFiles={hostFiles}
        client={client}
        serverId={serverId}
        room={room}
      />
    </View>
  );
}

function useAttachmentPreviewStyle(hasText: boolean) {
  return useMemo(
    () => [
      userMessageStylesheet.attachmentPreviewContainer,
      hasText ? userMessageStylesheet.imagePreviewSpacing : undefined,
    ],
    [hasText],
  );
}

function InlineImageRef({
  image,
  onOpen,
  children,
}: {
  image: UserMessageImageAttachment;
  onOpen: (image: UserMessageImageAttachment) => void;
  children: string;
}) {
  const handlePress = useCallback(() => onOpen(image), [image, onOpen]);
  const dataSet = useMemo(() => ({ tokenSource: children }), [children]);
  return (
    <Text
      style={userMessageStylesheet.inlineRef}
      onPress={handlePress}
      accessibilityRole="button"
      testID="user-message-inline-image-ref"
      dataSet={dataSet}
    >
      {children}
    </Text>
  );
}

function InlineRef({ children }: { children: string }) {
  const dataSet = useMemo(() => ({ tokenSource: children }), [children]);
  return (
    <Text style={userMessageStylesheet.inlineRef} dataSet={dataSet}>
      {children}
    </Text>
  );
}

function renderFindMarks(text: string, mark: ChatFindMark | null, keyAt: number): ReactNode {
  if (!mark) return text;
  const ranges = findTextMarks(text, mark.text, mark);
  if (ranges.length === 0) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const range of ranges) {
    if (range.start > at) parts.push(text.slice(at, range.start));
    parts.push(
      <Text
        key={`mark:${keyAt + range.start}`}
        style={userMessageStylesheet.findMark(mark.opacity)}
      >
        {text.slice(range.start, range.end)}
      </Text>,
    );
    at = range.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/**
 * `[Image #1]`-style attachment tokens render as chips where the user typed them. A chip whose
 * image is shown opens it. Words a search result jumped to are marked in the text between chips.
 */
function renderInlineRefChips(
  text: string,
  offset: number,
  imagesByLabel: ReadonlyMap<string, UserMessageImageAttachment>,
  onOpenImage: (image: UserMessageImageAttachment) => void,
  findMark: ChatFindMark | null,
): ReactNode {
  const tokens = findInlineRefTokens(text);
  if (tokens.length === 0) return renderFindMarks(text, findMark, offset);
  const parts: ReactNode[] = [];
  let at = 0;
  for (const token of tokens) {
    if (token.start > at) {
      parts.push(renderFindMarks(text.slice(at, token.start), findMark, offset + at));
    }
    const image = imagesByLabel.get(token.label);
    const label = text.slice(token.start, token.end);
    parts.push(
      image ? (
        <InlineImageRef key={offset + token.start} image={image} onOpen={onOpenImage}>
          {label}
        </InlineImageRef>
      ) : (
        <InlineRef key={offset + token.start}>{label}</InlineRef>
      ),
    );
    at = token.end;
  }
  if (at < text.length) parts.push(renderFindMarks(text.slice(at), findMark, offset + at));
  return parts;
}

// The time and actions row shows on hover, on touch screens, and while a waiting note's clock is up.
function shouldShowTrailingRow(input: {
  isPending: boolean;
  hasContent: boolean;
  revealsWithoutHover: boolean;
  isHovered: boolean;
  hasWaitingNote: boolean;
}): boolean {
  if (input.isPending || !input.hasContent) return false;
  return input.revealsWithoutHover || input.isHovered || input.hasWaitingNote;
}

type PaintPromptText = (text: string, start: number) => ReactNode;

/** A prompt as it was written, with the chat's file, command and skill pills. */
function PromptBody({ source, paintText }: { source: string; paintText: PaintPromptText }) {
  const prompt = usePromptLanguage();
  return (
    <PromptText
      source={source}
      prompt={prompt}
      paintText={paintText}
      style={userMessageStylesheet.text}
    />
  );
}

/** A person's prompt shows pills. A notification from another agent shows as plain text. */
function UserMessageText({
  text,
  isFromAgent,
  imagesByLabel,
  onOpenImage,
  findMark,
}: {
  text: string;
  isFromAgent: boolean;
  imagesByLabel: ReadonlyMap<string, UserMessageImageAttachment>;
  onOpenImage: (image: UserMessageImageAttachment) => void;
  findMark: ChatFindMark | null;
}) {
  const paintText = useCallback<PaintPromptText>(
    (run, start) => renderInlineRefChips(run, start, imagesByLabel, onOpenImage, findMark),
    [findMark, imagesByLabel, onOpenImage],
  );
  if (!isFromAgent) {
    return <PromptBody source={text} paintText={paintText} />;
  }
  return (
    <AppearanceText selectable style={userMessageStylesheet.text} dataSet={MESSAGE_TEXT_DATASET}>
      {paintText(text, 0)}
    </AppearanceText>
  );
}

const EMPTY_USER_IMAGES: UserMessageImageAttachment[] = [];
const EMPTY_USER_ATTACHMENTS: AgentAttachment[] = [];

function getUserMessageContainerStyle(
  disableOuterSpacing: boolean,
  isFirstInGroup: boolean,
  isLastInGroup: boolean,
): StyleProp<ViewStyle> {
  if (disableOuterSpacing) {
    return userMessageStylesheet.container;
  }
  return [
    userMessageStylesheet.container,
    isFirstInGroup ? userMessageStylesheet.containerFirstInGroup : null,
    isLastInGroup ? userMessageStylesheet.containerLastInGroup : null,
    !isFirstInGroup || !isLastInGroup ? userMessageStylesheet.containerSpacing : null,
  ];
}

function canRewindUserMessage(
  capabilities: AgentCapabilityFlags | undefined,
  messageId: string | undefined,
  hasContent: boolean,
): capabilities is AgentCapabilityFlags {
  return hasRewindCapabilities(capabilities) && isRewindableMessage(messageId, hasContent);
}

type ResolvedUserMessageProps = Omit<
  UserMessageProps,
  "author" | "images" | "attachments" | "isFirstInGroup" | "isLastInGroup" | "isPending"
> & {
  author: ResolvedAuthor | null;
  images: UserMessageImageAttachment[];
  attachments: AgentAttachment[];
  isFirstInGroup: boolean;
  isLastInGroup: boolean;
  isPending: boolean;
};

type UserMessageBodyProps = Omit<ResolvedUserMessageProps, "images" | "attachmentFiles"> &
  ReturnType<typeof useUserMessageContents>;

/**
 * What the message carries, from its own row, this client's index of sent pictures and the files the
 * host saved.
 */
function useUserMessageContents({
  serverId,
  agentId,
  messageId,
  clientMessageId,
  images: ownImages,
  attachments,
  attachmentFiles,
}: Pick<
  ResolvedUserMessageProps,
  | "serverId"
  | "agentId"
  | "messageId"
  | "clientMessageId"
  | "images"
  | "attachments"
  | "attachmentFiles"
>) {
  const indexedImages = useSentMessageImagesStore((state) =>
    selectSentMessageImages(state, { serverId, agentId, messageIds: [clientMessageId, messageId] }),
  );
  const ownLocalImages = useMemo(
    () =>
      ownImages.filter(
        (image): image is AttachmentMetadata => image.storageType !== "daemon-upload",
      ),
    [ownImages],
  );
  const ownDaemonImages = useMemo(
    () =>
      ownImages.filter(
        (image): image is DaemonUploadedImageAttachment => image.storageType === "daemon-upload",
      ),
    [ownImages],
  );
  const files = useUserMessageFiles({
    serverId,
    localImages: ownLocalImages.length > 0 ? ownLocalImages : indexedImages,
    hasLocalAttachments: attachments.length > 0,
    attachmentFiles,
    uploadedImages: ownDaemonImages,
  });

  // Optimistic rows know both ids; remember the daemon id so the images still resolve once
  // the row is rebuilt from the daemon timeline.
  useEffect(() => {
    if (ownImages.length === 0 || !serverId || !agentId || !clientMessageId || !messageId) return;
    if (messageId === clientMessageId) return;
    useSentMessageImagesStore.getState().alias({
      serverId,
      agentId,
      fromMessageId: clientMessageId,
      toMessageId: messageId,
    });
  }, [agentId, clientMessageId, messageId, ownImages.length, serverId]);
  return files;
}

function UserMessageBody({
  itemId,
  sender,
  ownerRelay,
  author,
  serverId,
  agentId,
  messageId,
  message,
  findMark = null,
  clientMessageId,
  images,
  imagesByLabel,
  hostFiles,
  attachments,
  timestamp,
  capabilities,
  client,
  isFirstInGroup,
  isLastInGroup,
  isPending,
  disableOuterSpacing,
  attachmentRoom,
  attachmentRulerRef,
}: UserMessageBodyProps & {
  attachmentRoom: MeasuredWidth | null;
  attachmentRulerRef: React.RefObject<View | null> | null;
}) {
  const revealsWithoutHover = useRevealsWithoutHover();
  const { t } = useTranslation();
  const [isHovered, setIsHovered] = useState(false);
  const resolvedDisableOuterSpacing = useDisableOuterSpacing(disableOuterSpacing);
  // To-do Run results the message carries (`ran C19, exit 0` and the end of the output) show
  // folded under the owner's own words.
  const { text: ownText, runs } = useMemo(() => splitTodoRunResults(message), [message]);
  // Results never reorder inside a sent message, so the place names one.
  const todoRuns = useMemo(
    () => runs.map((run, place) => ({ run, id: `${itemId}:run:${place}` })),
    [itemId, runs],
  );
  const hasText = message.trim().length > 0;
  const hasOwnText = ownText.trim().length > 0;
  const [lightboxMetadata, setLightboxMetadata] = useState<AttachmentMetadata | null>(null);
  const handleLightboxClose = useCallback(() => setLightboxMetadata(null), []);
  const lightboxSource = useMemo<ImageLightboxSource | null>(
    () => (lightboxMetadata ? { type: "attachment", metadata: lightboxMetadata } : null),
    [lightboxMetadata],
  );
  // An `[Image #N]` chip in the text opens its image here; the attachment line has its own viewer.
  const openInlineImage = useCallback((image: UserMessageImageAttachment) => {
    if (image.storageType !== "daemon-upload") setLightboxMetadata(image);
  }, []);
  const hasAttachments = images.length > 0 || attachments.length + hostFiles.length > 0;
  const getMessageContent = useCallback(() => message, [message]);
  const hasWaitingNote = useMessageHasWaitingNote();
  const hasContent = hasText || hasAttachments;
  const showTrailingRow = shouldShowTrailingRow({
    isPending,
    hasContent,
    revealsWithoutHover,
    isHovered,
    hasWaitingNote,
  });
  const showRewind = canRewindUserMessage(capabilities, messageId, hasContent);
  const formattedTimestamp = useMemo(
    () => formatMessageTimestamp(new Date(timestamp)),
    [timestamp],
  );

  const handlePointerEnter = useCallback(() => setIsHovered(true), []);
  const handlePointerLeave = useCallback(() => setIsHovered(false), []);

  const containerStyle = useMemo(
    () => getUserMessageContainerStyle(resolvedDisableOuterSpacing, isFirstInGroup, isLastInGroup),
    [resolvedDisableOuterSpacing, isFirstInGroup, isLastInGroup],
  );
  const trailingRowStyle = useMemo(
    () => [
      userMessageStylesheet.trailingRow,
      showTrailingRow
        ? userMessageStylesheet.trailingRowVisible
        : userMessageStylesheet.trailingRowHidden,
    ],
    [showTrailingRow],
  );

  return (
    <View style={containerStyle} testID="user-message" aria-busy={isPending}>
      <View
        style={userMessageStylesheet.content}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      >
        {sender && !ownerRelay ? <MessageSender sender={sender} serverId={serverId} /> : null}
        <MessageAuthor serverId={serverId} author={author} />
        <View style={userMessageStylesheet.bubble}>
          <MessagePreview itemId={itemId} text={ownText} hasAttachments={hasAttachments}>
            {attachmentRoom ? (
              <UserMessageAttachments
                images={images}
                attachments={attachments}
                hostFiles={hostFiles}
                hasText={hasText}
                client={client}
                serverId={serverId}
                room={attachmentRoom}
              />
            ) : null}
            {hasOwnText ? (
              <UserMessageText
                text={ownText}
                isFromAgent={Boolean(sender) && !ownerRelay}
                imagesByLabel={imagesByLabel}
                onOpenImage={openInlineImage}
                findMark={findMark}
              />
            ) : null}
            {todoRuns.map(({ run, id }) => (
              <TodoRunOutput key={id} expansionId={id} run={run} />
            ))}
          </MessagePreview>
        </View>
        {ownerRelay ? <MessageRelay relay={ownerRelay} serverId={serverId} /> : null}
        <PinChecklist serverId={serverId} agentId={agentId} itemId={itemId} images={images} />
        <MessageWaitLine serverId={serverId} messageId={clientMessageId} isPending={isPending}>
          <View
            style={trailingRowStyle}
            pointerEvents={showTrailingRow ? "auto" : "none"}
            testID="user-message-trailing-row"
          >
            <Text style={userMessageStylesheet.timestampText} testID="user-message-timestamp">
              {formattedTimestamp}
            </Text>
            {showRewind ? (
              <UserMessageRewindMenu
                serverId={serverId}
                agentId={agentId}
                messageId={messageId}
                clientMessageId={clientMessageId}
                client={client}
                images={images}
                attachments={attachments}
                capabilities={capabilities}
                rewoundText={message}
              />
            ) : null}
            {hasText ? (
              <>
                <MessageNoteControls getQuote={getMessageContent} />
                <TurnCopyButton
                  getContent={getMessageContent}
                  containerStyle={userMessageStylesheet.copyButton}
                  accessibilityLabel={t("message.actions.copyMessage")}
                />
              </>
            ) : null}
          </View>
        </MessageWaitLine>
      </View>
      {attachmentRoom && attachmentRulerRef ? (
        <View
          ref={attachmentRulerRef}
          testID="user-message-attachment-ruler"
          style={userMessageStylesheet.attachmentLineRuler}
          onLayout={attachmentRoom.onLayout}
          pointerEvents="none"
        />
      ) : null}
      <AttachmentLightbox source={lightboxSource} onClose={handleLightboxClose} />
    </View>
  );
}

/** Measures the message row width only when the user message carries images or attachments. */
function UserMessageWithAttachments(props: UserMessageBodyProps) {
  const attachmentRulerRef = useRef<View>(null);
  const attachmentRoom = useMeasuredWidth(attachmentRulerRef);
  return (
    <UserMessageBody
      {...props}
      attachmentRoom={attachmentRoom}
      attachmentRulerRef={attachmentRulerRef}
    />
  );
}

export const UserMessage = memo(function UserMessage({
  author = null,
  images = EMPTY_USER_IMAGES,
  attachments = EMPTY_USER_ATTACHMENTS,
  attachmentFiles,
  isFirstInGroup = true,
  isLastInGroup = true,
  isPending = false,
  ...rest
}: UserMessageProps) {
  const contents = useUserMessageContents({ ...rest, images, attachments, attachmentFiles });
  // The files the host saved count from the start: their pictures load later, and must not mount
  // the message again when they arrive.
  const mayShowAttachments =
    contents.images.length > 0 || attachments.length > 0 || Boolean(attachmentFiles?.length);
  const body: UserMessageBodyProps = {
    ...rest,
    ...contents,
    author,
    attachments,
    isFirstInGroup,
    isLastInGroup,
    isPending,
  };
  if (mayShowAttachments) return <UserMessageWithAttachments {...body} />;
  return <UserMessageBody {...body} attachmentRoom={null} attachmentRulerRef={null} />;
});

interface AssistantTurnFooterProps {
  getContent?: () => string;
  completedAt?: Date;
  durationMs?: number | null;
  onFork?: (target: AssistantForkTarget) => Promise<void> | void;
  /** What the provider reported about the turn. Without any, the footer has no stats button. */
  metrics?: AgentMetric[];
}

const assistantTurnFooterStylesheet = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minWidth: 0,
    minHeight: 24,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  actions: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    gap: messageActionGap(theme),
  },
  copyButton: {
    alignSelf: "center",
    padding: theme.spacing[1],
    paddingTop: theme.spacing[1],
    marginTop: 0,
    marginLeft: -theme.spacing[1],
  },
  labelButton: {
    flex: 1,
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
  },
  label: {
    width: "100%",
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
    // React Native Web preserves trailing spaces at line wraps by default.
    ...(isWeb ? { whiteSpace: "normal" } : {}),
  },
  overlappingLabel: {
    marginLeft: "-100%",
  },
  hiddenLabel: {
    opacity: 0,
  },
}));

const TIMESTAMP_REVEAL_MS = 3000;

/**
 * Footer rendered next to the copy button at the end of an assistant turn.
 * Shows the turn duration and swaps to the end timestamp when both are known.
 * A turn without a visible start shows its end timestamp directly.
 */
// oxlint-disable-next-line complexity
export const AssistantTurnFooter = memo(function AssistantTurnFooter({
  getContent,
  completedAt,
  durationMs,
  onFork,
  metrics,
}: AssistantTurnFooterProps) {
  const { t } = useTranslation();
  const { finePointer } = usePointerCapabilities();
  const [hovered, setHovered] = useState(false);
  const [pressedReveal, setPressedReveal] = useState(false);
  const revealTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (revealTimerRef.current) {
        clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
    };
  }, []);

  const durationLabel = useMemo(
    () =>
      durationMs !== undefined && durationMs !== null ? getTurnDurationLabel(durationMs, t) : "",
    [durationMs, t],
  );
  const timestampLabel = useMemo(
    () => (completedAt ? formatMessageTimestamp(completedAt) : ""),
    [completedAt],
  );

  const primaryLabel = durationLabel || timestampLabel;
  const canSwap = Boolean(durationLabel && timestampLabel);
  const showTimestamp = canSwap && (finePointer ? hovered : pressedReveal);

  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  const handlePress = useCallback(() => {
    if (finePointer || !canSwap) return;
    if (revealTimerRef.current) {
      clearTimeout(revealTimerRef.current);
    }
    setPressedReveal((prev) => !prev);
    revealTimerRef.current = setTimeout(() => {
      setPressedReveal(false);
      revealTimerRef.current = null;
    }, TIMESTAMP_REVEAL_MS);
  }, [canSwap, finePointer]);
  const handleFork = useCallback(
    (target: AssistantForkTarget) => {
      return onFork?.(target);
    },
    [onFork],
  );
  const canFork = Boolean(onFork);
  const hasMetrics = metrics !== undefined && metrics.length > 0;

  return (
    <View style={assistantTurnFooterStylesheet.container}>
      {getContent || canFork || hasMetrics ? (
        <View style={assistantTurnFooterStylesheet.actions}>
          {getContent ? (
            <TurnCopyButton
              getContent={getContent}
              containerStyle={assistantTurnFooterStylesheet.copyButton}
            />
          ) : null}
          {canFork ? <AssistantForkMenu onFork={handleFork} /> : null}
          {getContent ? <MessageNoteControls getQuote={getContent} /> : null}
          {hasMetrics ? <TurnMetricsButton metrics={metrics} /> : null}
        </View>
      ) : null}
      {primaryLabel ? (
        <Pressable
          style={assistantTurnFooterStylesheet.labelButton}
          onPress={handlePress}
          onHoverIn={handleHoverIn}
          onHoverOut={handleHoverOut}
          accessibilityRole={canSwap ? "button" : undefined}
          accessibilityLabel={canSwap ? `${durationLabel}, ended ${timestampLabel}` : primaryLabel}
        >
          {/* Both labels participate in layout at the available width. Overlapping their
              columns reserves the taller wrapped height without measuring text or characters. */}
          <Text
            testID={!showTimestamp ? "turn-footer-timing-label" : undefined}
            aria-hidden={showTimestamp}
            style={[
              assistantTurnFooterStylesheet.label,
              showTimestamp && assistantTurnFooterStylesheet.hiddenLabel,
            ]}
          >
            {primaryLabel}
          </Text>
          {canSwap ? (
            <Text
              testID={showTimestamp ? "turn-footer-timing-label" : undefined}
              aria-hidden={!showTimestamp}
              style={[
                assistantTurnFooterStylesheet.label,
                assistantTurnFooterStylesheet.overlappingLabel,
                !showTimestamp && assistantTurnFooterStylesheet.hiddenLabel,
              ]}
            >
              {timestampLabel}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
});

interface LiveElapsedProps {
  startedAt: Date;
  active?: boolean;
  style?: StyleProp<TextStyle>;
  testID?: string;
}

/**
 * Ticks every second to render an elapsed duration. Isolated from parents so
 * only this component re-renders on each tick.
 */
export const LiveElapsed = memo(function LiveElapsed({
  startedAt,
  active = true,
  style,
  testID,
}: LiveElapsedProps) {
  const startedAtMs = startedAt.getTime();
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - startedAtMs));
  const visibleElapsedMs = active ? Math.max(0, Date.now() - startedAtMs) : elapsedMs;

  useEffect(() => {
    if (!active) {
      return;
    }
    setElapsedMs(Math.max(0, Date.now() - startedAtMs));
    const handle = setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAtMs));
    }, 1000);
    return () => clearInterval(handle);
  }, [active, startedAtMs]);

  return (
    <Text style={style} testID={testID}>
      {formatDuration(visibleElapsedMs)}
    </Text>
  );
});

interface AssistantMessageProps {
  renderFullContent?: boolean;
  /** Words a search result jumped to, marked until the mark fades (native). */
  findMark?: ChatFindMark | null;
  occurrenceKey: string;
  message: string;
  /** Where a reply being written gets its text between two renders, and by which row. */
  itemId?: string;
  liveReplies?: LiveReplies;
  timestamp: number;
  workspaceRoot?: string;
  serverId?: string;
  client?: DaemonClient | null;
  spacing?: "default" | "compactTop" | "compactBottom" | "compactBoth";
  phase: MarkdownPhase;
}

export const assistantMessageStylesheet = StyleSheet.create((theme) => ({
  container: {
    paddingVertical: theme.spacing[3],
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
  containerCompactTop: {
    paddingTop: 0,
  },
  containerCompactBottom: {
    paddingBottom: 0,
  },
  cappedNotice: {
    marginTop: theme.spacing[3],
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontStyle: "italic",
    color: theme.colors.foregroundMuted,
  },
  imageFrame: {
    width: "100%",
    minHeight: 160,
    marginHorizontal: -theme.spacing[1],
  },
  imageSurface: {
    width: "100%",
    overflow: "hidden",
    position: "relative",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  imageLoadingOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  imageState: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[6],
    gap: theme.spacing[2],
  },
  imageErrorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));

const turnCopyButtonStylesheet = StyleSheet.create((theme) => ({
  container: {
    alignSelf: "flex-start",
    padding: theme.spacing[2],
    paddingTop: 0,
    marginTop: theme.spacing[2],
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
  iconHoveredColor: {
    color: theme.colors.foreground,
  },
}));

interface TurnCopyButtonProps {
  getContent: () => string;
  containerStyle?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  copiedAccessibilityLabel?: string;
}

export const TurnCopyButton = memo(function TurnCopyButton({
  getContent,
  containerStyle,
  accessibilityLabel,
  copiedAccessibilityLabel,
}: TurnCopyButtonProps) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchSlop = useTouchSlop(MESSAGE_ACTION_SLOP);

  const handleCopy = useCallback(async () => {
    const content = getContent();
    if (!content) {
      return;
    }

    await writeMarkdownToRichClipboard(content, getDefaultMarkdownClipboardEnvironment());
    setCopied(true);

    if (copyTimeoutRef.current) {
      clearTimeout(copyTimeoutRef.current);
    }

    copyTimeoutRef.current = setTimeout(() => {
      setCopied(false);
      copyTimeoutRef.current = null;
    }, 1500);
  }, [getContent]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const pressableStyle = useMemo(
    () => [turnCopyButtonStylesheet.container, containerStyle],
    [containerStyle],
  );

  return (
    <Pressable
      onPress={handleCopy}
      style={pressableStyle}
      hitSlop={touchSlop.hitSlop}
      accessibilityRole="button"
      accessibilityLabel={
        copied
          ? (copiedAccessibilityLabel ?? t("message.actions.copied"))
          : (accessibilityLabel ?? t("message.actions.copyTurn"))
      }
    >
      {({ hovered }) => {
        const iconColor = hovered
          ? turnCopyButtonStylesheet.iconHoveredColor.color
          : turnCopyButtonStylesheet.iconColor.color;
        return (
          <>
            {copied ? (
              <Check size={ICON_SIZE.sm} color={iconColor} />
            ) : (
              <Copy size={ICON_SIZE.sm} color={iconColor} />
            )}
            {touchSlop.area}
          </>
        );
      }}
    </Pressable>
  );
});

const expandableBadgeStylesheet = StyleSheet.create((theme) => ({
  container: {
    marginHorizontal: -13,
  },
  containerSpacing: {
    marginBottom: theme.spacing[1],
  },
  containerLastInSequence: {
    marginBottom: theme.spacing[4],
  },
  pressable: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    overflow: "hidden",
  },
  pressablePressed: {
    opacity: 0.9,
  },
  disclosureButton: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    flexDirection: "row",
    alignItems: "center",
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  labelRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    overflow: "hidden",
  },
  // The secondary label gives up its width first. The cap leaves it room beside a very long
  // qualifier.
  qualifier: {
    flexShrink: 0,
    maxWidth: "50%",
    paddingStart: theme.spacing[2],
  },
  iconBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    marginRight: theme.spacing[1],
    backgroundColor: "transparent",
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    flexShrink: 0,
  },
  labelShrinkable: {
    flexShrink: 1,
    minWidth: 0,
  },
  labelActive: {
    color: theme.colors.foreground,
  },
  labelLoading: {
    color: theme.colors.foreground,
    opacity: 0.72,
  },
  // Shared by the secondary label and the qualifier.
  secondaryText: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  secondaryLabel: {
    marginLeft: theme.spacing[2],
  },
  secondaryTextActive: {
    color: theme.colors.foreground,
  },
  openFileButton: {
    marginRight: theme.spacing[2],
    marginLeft: theme.spacing[1],
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
    flexShrink: 0,
  },
  detailWrapper: {
    borderBottomLeftRadius: theme.borderRadius.lg,
    borderBottomRightRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderTopWidth: 0,
    borderColor: theme.colors.border,
    padding: 0,
    gap: 0,
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    ...(isWeb ? { cursor: "auto" as const, userSelect: "text" as const } : {}),
  },
  pressableExpanded: {
    backgroundColor: theme.colors.surfaceHover,
  },
  pressableExpandedAttached: {
    borderColor: theme.colors.border,
    borderBottomLeftRadius: 0,
    borderBottomRightRadius: 0,
  },
  // Details that do not sit in a card leave the header as a lone highlighted pill.
  pressableExpandedDetached: {
    borderRadius: theme.borderRadius.full,
  },
  detailWrapperBorderless: {
    borderWidth: 0,
  },
}));

export const AssistantMessage = memo(function AssistantMessage({
  renderFullContent = false,
  findMark = null,
  occurrenceKey,
  message: messageAtRender,
  itemId,
  liveReplies,
  timestamp,
  workspaceRoot,
  serverId,
  client,
  spacing = "default",
  phase,
}: AssistantMessageProps) {
  const { t } = useTranslation();
  const isPaced = !renderFullContent && isTextRevealPacingSupported();
  const message = useReplyNow(messageAtRender, itemId, isPaced ? undefined : liveReplies);
  const liveText = useMemo<LiveText | undefined>(() => {
    if (!isPaced || !itemId || !liveReplies) return undefined;
    return {
      read: () => {
        const text = liveReplies.read(itemId);
        return text === null ? null : capAssistantMessageForRender(text).text;
      },
      subscribe: liveReplies.subscribe,
    };
  }, [isPaced, itemId, liveReplies]);
  const renderedMessage = useMemo(
    () =>
      renderFullContent ? { text: message, capped: false } : capAssistantMessageForRender(message),
    [message, renderFullContent],
  );
  const revealedText = useRevealedText(renderedMessage.text, phase, liveText);
  const revealedMessage = renderFullContent ? renderedMessage.text : revealedText;

  const assistantContainerStyle = useMemo(
    () => [
      assistantMessageStylesheet.container,
      (spacing === "compactTop" || spacing === "compactBoth") &&
        assistantMessageStylesheet.containerCompactTop,
      (spacing === "compactBottom" || spacing === "compactBoth") &&
        assistantMessageStylesheet.containerCompactBottom,
    ],
    [spacing],
  );
  const revealDataSet = useMemo(
    () =>
      isRenderProfileEnabled()
        ? {
            ...MESSAGE_TEXT_DATASET,
            revealKey: occurrenceKey,
            revealLength: String(revealedMessage.length),
          }
        : MESSAGE_TEXT_DATASET,
    [occurrenceKey, revealedMessage.length],
  );
  const streaming = phase !== "complete" || revealedMessage.length < renderedMessage.text.length;
  // COMPAT(questionWithdraw): a host that does not close withdrawn questions shows ✖️ lines as
  // written, so the chat never says "withdrawn" while the question stays open.
  const withdrawSupported = useHostFeature(serverId, "questionWithdraw");
  // COMPAT(questionHold): the same for ⏸️ lines on a host that does not hold questions.
  const holdSupported = useHostFeature(serverId, "questionHold");
  // COMPAT(questionAnswered): the same for ✅ lines on a host that does not close answered questions.
  const answeredSupported = useHostFeature(serverId, "questionAnswered");
  const heldLabels = useContext(HeldQuestionsContext);
  const elsewhere = useContext(ElsewhereQuestionsContext);
  const segments = useMemo(
    () =>
      splitQuestionLines(revealedMessage, streaming, {
        withdraw: withdrawSupported,
        hold: holdSupported,
        answered: answeredSupported,
        heldLabels,
        elsewhereLines: elsewhere,
      }),
    [
      answeredSupported,
      elsewhere,
      heldLabels,
      holdSupported,
      revealedMessage,
      streaming,
      withdrawSupported,
    ],
  );

  const measureMessage = useStableEvent((event: import("react-native").LayoutChangeEvent) => {
    setAssistantMessageHeight({ markdown: revealedMessage, ...event.nativeEvent.layout });
  });
  const renderMarkdown = (text: string, key?: string) => (
    <MarkdownRenderer
      key={key}
      text={text}
      agentCommands
      streaming={streaming}
      client={client}
      workspaceRoot={workspaceRoot}
      serverId={serverId}
      messageAt={timestamp}
      occurrenceKey={occurrenceKey && key ? `${occurrenceKey}:${key}` : occurrenceKey}
      itemTimestampMs={phase === "complete" ? timestamp : undefined}
      findMark={findMark}
    />
  );
  const split = segments.some((segment) => segment.kind !== "markdown") ? segments : null;
  const questionTap = useQuestionTap(revealedMessage);
  return (
    <View
      ref={questionTap.ref}
      testID="assistant-message"
      dataSet={revealDataSet}
      style={assistantContainerStyle}
      onLayout={measureMessage}
    >
      <MarkdownTextPressContext.Provider value={questionTap.onTextPress}>
        <ReplyPicturesProvider>
          {split ? (
            <MarkdownBlockStack>
              {split.map((segment, index) => {
                switch (segment.kind) {
                  case "markdown":
                    return renderMarkdown(segment.text, `markdown-${index}`);
                  case "withdrawn":
                    return (
                      <WithdrawnQuestionLines
                        key={`withdrawn-${segment.questions.map((question) => question.label).join("-")}`}
                        questions={segment.questions}
                      />
                    );
                  case "held":
                    return (
                      <HeldQuestionLines
                        key={`held-${segment.holds.map((hold) => hold.labels.join("-")).join("_")}`}
                        holds={segment.holds}
                      />
                    );
                  case "answered":
                    return (
                      <AnsweredQuestionLine
                        key={`answered-${segment.labels.join("-")}`}
                        labels={segment.labels}
                      />
                    );
                  case "heldTag":
                    return (
                      <HeldQuestionTag key={`held-tag-${segment.label}`} label={segment.label} />
                    );
                  case "elsewhere": {
                    const mark = elsewhere?.get(segment.line);
                    return mark ? (
                      <ElsewhereQuestionLine key={`elsewhere-${segment.line}`} mark={mark} />
                    ) : null;
                  }
                }
              })}
            </MarkdownBlockStack>
          ) : (
            renderMarkdown(revealedMessage)
          )}
        </ReplyPicturesProvider>
      </MarkdownTextPressContext.Provider>
      {renderedMessage.capped && phase === "complete" ? (
        <Text
          testID="assistant-message-capped-notice"
          style={assistantMessageStylesheet.cappedNotice}
        >
          {t("agentStream.messageCapped")}
        </Text>
      ) : null}
    </View>
  );
});

interface SpeakMessageProps {
  message: string;
  timestamp: number;
  disableOuterSpacing?: boolean;
}

const speakMessageStylesheet = StyleSheet.create((theme) => ({
  container: {
    paddingVertical: theme.spacing[3],
  },
  containerSpacing: {
    marginBottom: theme.spacing[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginBottom: theme.spacing[2],
  },
  headerLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  text: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.content,
    lineHeight: Math.round(theme.fontSize.content * theme.contentLineRatio),
    color: theme.colors.foreground,
    ...(isWeb ? { userSelect: "text" as const } : {}),
  },
}));

export const SpeakMessage = memo(function SpeakMessage({
  message,
  timestamp: _timestamp,
  disableOuterSpacing,
}: SpeakMessageProps) {
  const { t } = useTranslation();
  const resolvedDisableOuterSpacing = useDisableOuterSpacing(disableOuterSpacing);
  const containerStyle = useMemo(
    () => [
      speakMessageStylesheet.container,
      !resolvedDisableOuterSpacing && speakMessageStylesheet.containerSpacing,
    ],
    [resolvedDisableOuterSpacing],
  );

  return (
    <View testID="speak-message" style={containerStyle}>
      <View style={speakMessageStylesheet.header}>
        <ThemedMicVocal size={12} uniProps={foregroundMutedColorMapping} />
        <Text style={speakMessageStylesheet.headerLabel}>{t("message.speak.header")}</Text>
      </View>
      <Text selectable style={speakMessageStylesheet.text}>
        {message}
      </Text>
    </View>
  );
});

interface NotificationProps {
  level: "info" | "warning" | "error";
  message: string;
  disableOuterSpacing?: boolean;
}

const notificationStylesheet = StyleSheet.create((theme) => ({
  container: {
    borderRadius: theme.borderRadius.md,
    overflow: "hidden",
  },
  containerSpacing: {
    marginBottom: theme.spacing[1],
  },
  infoBg: {
    backgroundColor: "rgba(147, 197, 253, 0.1)",
  },
  warningBg: {
    backgroundColor: "rgba(245, 158, 11, 0.1)",
  },
  errorBg: {
    backgroundColor: "rgba(239, 68, 68, 0.1)",
  },
  content: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: 10,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  iconContainer: {
    flexShrink: 0,
    height: 20,
    justifyContent: "center",
  },
  textContainer: {
    flex: 1,
  },
  messageText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: textLine(theme, 20),
  },
}));

export const Notification = memo(function Notification({
  level,
  message,
  disableOuterSpacing,
}: NotificationProps) {
  const resolvedDisableOuterSpacing = useDisableOuterSpacing(disableOuterSpacing);

  const typeConfig = {
    info: {
      bg: notificationStylesheet.infoBg,
      iconColorMapping: infoColorMapping,
      Icon: ThemedNotificationInfo,
    },
    warning: {
      bg: notificationStylesheet.warningBg,
      iconColorMapping: warningColorMapping,
      Icon: ThemedNotificationWarning,
    },
    error: {
      bg: notificationStylesheet.errorBg,
      iconColorMapping: destructiveColorMapping,
      Icon: ThemedNotificationError,
    },
  };

  const config = typeConfig[level];
  const IconComponent = config.Icon;

  const containerStyle = useMemo(
    () => [
      notificationStylesheet.container,
      !resolvedDisableOuterSpacing && notificationStylesheet.containerSpacing,
      config.bg,
    ],
    [resolvedDisableOuterSpacing, config.bg],
  );
  return (
    <View style={containerStyle}>
      <View style={notificationStylesheet.content}>
        <View style={notificationStylesheet.row}>
          <View style={notificationStylesheet.iconContainer}>
            <IconComponent size={16} uniProps={config.iconColorMapping} />
          </View>
          <View style={notificationStylesheet.textContainer}>
            <Text style={notificationStylesheet.messageText} selectable>
              {message}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
});

const StyledSwitchIcon = withUnistyles(ArrowRightLeft, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const StyledChevronDownIcon = withUnistyles(ChevronDown, (theme) => ({
  color: theme.colors.foregroundMuted,
}));
const StyledChevronRightIcon = withUnistyles(ChevronRight, (theme) => ({
  color: theme.colors.foregroundMuted,
}));

export interface ProviderSwitchMarkerProps {
  serverId?: string | null;
  fromProvider: AgentProvider;
  toProvider: AgentProvider;
  fromModel?: string | null;
  toModel?: string | null;
  context?: ProviderSwitchContextSummary;
}

const providerSwitchStylesheet = StyleSheet.create((theme) => ({
  wrapper: {
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[2],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    width: "100%",
  },
  line: {
    flex: 1,
    minWidth: 12,
    height: 1,
    backgroundColor: theme.colors.border,
  },
  triggerButton: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "85%",
  },
  triggerContent: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
    gap: theme.spacing[1.5],
  },
  triggerText: {
    flexShrink: 1,
    minWidth: 0,
    fontFamily: theme.fontFamily.ui,
    fontSize: 13,
    color: theme.colors.foregroundMuted,
  },
  chevronSlot: {
    width: 12,
    height: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  detailsCard: {
    alignSelf: "center",
    maxWidth: 480,
    width: "100%",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    gap: theme.spacing[1],
  },
  detailRow: {
    fontFamily: theme.fontFamily.ui,
    fontSize: 12,
    color: theme.colors.foregroundMuted,
  },
}));

function resolveProviderSwitchLabel(
  provider: string,
  entries: ReturnType<typeof useProvidersSnapshot>["entries"],
): string {
  return entries?.find((entry) => entry.provider === provider)?.label ?? provider;
}

function resolveProviderSwitchModelLabel(
  provider: string,
  modelId: string | null | undefined,
  entries: ReturnType<typeof useProvidersSnapshot>["entries"],
): string | null {
  if (!modelId) return null;
  const entry = entries?.find((candidate) => candidate.provider === provider);
  return entry?.models?.find((model) => model.id === modelId)?.label ?? modelId;
}

function formatProviderSwitchEndpoint(providerLabel: string, modelLabel: string | null): string {
  return modelLabel ? `${providerLabel} (${modelLabel})` : providerLabel;
}

export const ProviderSwitchMarker = memo(function ProviderSwitchMarker({
  serverId = null,
  fromProvider,
  toProvider,
  fromModel,
  toModel,
  context,
}: ProviderSwitchMarkerProps) {
  const { t } = useTranslation();
  const { entries: providerEntries } = useProvidersSnapshot(serverId);
  const [expanded, setExpanded] = useState(false);
  const handleToggle = useCallback(() => setExpanded((prev) => !prev), []);

  const fromLabel = resolveProviderSwitchLabel(fromProvider, providerEntries);
  const toLabel = resolveProviderSwitchLabel(toProvider, providerEntries);
  const fromModelLabel = resolveProviderSwitchModelLabel(fromProvider, fromModel, providerEntries);
  const toModelLabel = resolveProviderSwitchModelLabel(toProvider, toModel, providerEntries);

  const title = t("message.providerSwitch.switched", {
    from: fromLabel,
    to: toLabel,
  });
  const contextLine = context
    ? t("message.providerSwitch.contextSummary", {
        count: context.includedItems,
        chars: context.charCount.toLocaleString(),
        budget: context.budgetChars.toLocaleString(),
      })
    : null;
  const reasonsLine =
    context?.truncated && context.omittedReasons?.length
      ? t("message.providerSwitch.trimmed", {
          reasons: context.omittedReasons
            .map((reason) => {
              if (reason === "tail_window_limit") {
                return t("message.providerSwitch.reasonTailWindow");
              }
              if (reason === "char_budget") {
                return t("message.providerSwitch.reasonCharBudget");
              }
              return reason;
            })
            .join(", "),
        })
      : null;

  let chevronIcon: React.ReactNode = null;
  if (context) {
    chevronIcon = expanded ? (
      <StyledChevronDownIcon size={12} />
    ) : (
      <StyledChevronRightIcon size={12} />
    );
  }

  return (
    <View style={providerSwitchStylesheet.wrapper} testID="provider-switch-marker">
      <View style={providerSwitchStylesheet.row}>
        <View style={providerSwitchStylesheet.line} />
        <Button
          variant="ghost"
          size="sm"
          style={providerSwitchStylesheet.triggerButton}
          onPress={context ? handleToggle : undefined}
          accessibilityLabel={title}
          testID="provider-switch-marker-toggle"
        >
          <View style={providerSwitchStylesheet.triggerContent}>
            <StyledSwitchIcon size={12} />
            <Text
              style={providerSwitchStylesheet.triggerText}
              numberOfLines={1}
              ellipsizeMode="tail"
            >
              {title}
            </Text>
            <View style={providerSwitchStylesheet.chevronSlot}>{chevronIcon}</View>
          </View>
        </Button>
        <View style={providerSwitchStylesheet.line} />
      </View>
      {expanded && context ? (
        <View style={providerSwitchStylesheet.detailsCard} testID="provider-switch-marker-details">
          <Text style={providerSwitchStylesheet.detailRow}>
            {`${formatProviderSwitchEndpoint(fromLabel, fromModelLabel)} → ${formatProviderSwitchEndpoint(toLabel, toModelLabel)}`}
          </Text>
          {contextLine ? (
            <Text style={providerSwitchStylesheet.detailRow}>{contextLine}</Text>
          ) : null}
          {reasonsLine ? (
            <Text style={providerSwitchStylesheet.detailRow}>{reasonsLine}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

interface TodoListCardProps {
  items: TodoEntry[];
  activity: TaskActivity;
  disableOuterSpacing?: boolean;
}

function taskActivityIcon(activity: TaskActivity) {
  switch (activity.type) {
    case "added":
      return Plus;
    case "started":
      return CircleDot;
    case "completed":
      return Check;
    default:
      return CheckSquare;
  }
}

const todoListCardStylesheet = StyleSheet.create((theme) => ({
  detailsWrapper: {
    padding: theme.spacing[2],
  },
  list: {
    gap: theme.spacing[1],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));

export const TodoListCard = memo(function TodoListCard({
  items,
  activity,
  disableOuterSpacing,
}: TodoListCardProps) {
  const { t } = useTranslation();
  const [isExpanded, setIsExpanded] = useState(false);
  const activityDisplay = useMemo(() => {
    if (activity.type === "created") {
      return {
        label: t("message.todo.activity.created", { count: activity.count }),
        secondaryLabel: undefined,
      };
    }
    return {
      label: t(`message.todo.activity.${activity.type}`),
      secondaryLabel: activity.task,
    };
  }, [activity, t]);

  const hold = useDisclosureHold();
  const toggleExpanded = useCallback(() => setIsExpanded((prev) => !prev), []);
  const handleToggle = useCallback(() => hold(toggleExpanded), [hold, toggleExpanded]);

  const renderDetails = useCallback(() => {
    return (
      <View style={todoListCardStylesheet.detailsWrapper}>
        <View style={todoListCardStylesheet.list}>
          {items.length === 0 ? (
            <Text style={todoListCardStylesheet.emptyText}>{t("message.todo.empty")}</Text>
          ) : (
            items.map((item) => <TaskListRow key={item.id ?? item.text} task={item} />)
          )}
        </View>
      </View>
    );
  }, [items, t]);

  return (
    <ExpandableBadge
      label={activityDisplay.label}
      secondaryLabel={activityDisplay.secondaryLabel}
      icon={taskActivityIcon(activity)}
      isExpanded={isExpanded}
      onToggle={handleToggle}
      renderDetails={renderDetails}
      disableOuterSpacing={disableOuterSpacing}
    />
  );
});

interface ExpandableBadgeProps {
  label: string;
  secondaryLabel?: string;
  /** Sits between the labels and keeps its width while the secondary label truncates. Memoize it. */
  renderQualifier?: RenderQualifier;
  icon?: ComponentType<{ size?: number; color?: string }>;
  isExpanded: boolean;
  style?: StyleProp<ViewStyle>;
  onToggle?: () => void;
  onOpenFile?: () => void;
  /** Right click (web) or long press (native) on the header, at the gesture's page point. */
  onFileContextMenu?: (point: { x: number; y: number }) => void;
  renderDetails?: () => ReactNode;
  isLoading?: boolean;
  isError?: boolean;
  isLastInSequence?: boolean;
  disableOuterSpacing?: boolean;
  borderlessWhenExpanded?: boolean;
  testID?: string;
}

interface ExpandableBadgeSecondaryLabelProps {
  secondaryLabel?: string;
  secondaryLabelStyle: StyleProp<TextStyle>;
  onLayout: ((event: LayoutChangeEvent) => void) | undefined;
}

function ExpandableBadgeSecondaryLabel({
  secondaryLabel,
  secondaryLabelStyle,
  onLayout,
}: ExpandableBadgeSecondaryLabelProps) {
  if (!secondaryLabel) {
    return null;
  }
  return (
    <Text style={secondaryLabelStyle} numberOfLines={1} onLayout={onLayout}>
      {secondaryLabel}
    </Text>
  );
}

interface ExpandableBadgeLabelRowProps {
  label: string;
  labelStyle: StyleProp<TextStyle>;
  secondaryLabel?: string;
  secondaryLabelStyle: StyleProp<TextStyle>;
  renderQualifier?: RenderQualifier;
  qualifierPaint: QualifierPaint;
  isLoading: boolean;
}

function ExpandableBadgeLabelRow({
  label,
  labelStyle,
  secondaryLabel,
  secondaryLabelStyle,
  renderQualifier,
  qualifierPaint,
  isLoading,
}: ExpandableBadgeLabelRowProps) {
  const measuring = useLabelMeasurements(isLoading);
  const restingSecondaryLabelStyle = useMemo(
    () => [expandableBadgeStylesheet.secondaryText, expandableBadgeStylesheet.secondaryLabel],
    [],
  );
  return (
    <View style={expandableBadgeStylesheet.labelRow} onLayout={measuring.onRowLayout}>
      <Text style={labelStyle} numberOfLines={1} onLayout={measuring.onLabelLayout}>
        {label}
      </Text>
      {renderQualifier ? (
        <View style={expandableBadgeStylesheet.qualifier}>{renderQualifier(qualifierPaint)}</View>
      ) : null}
      <ExpandableBadgeSecondaryLabel
        secondaryLabel={secondaryLabel}
        secondaryLabelStyle={secondaryLabelStyle}
        onLayout={measuring.onSecondaryLayout}
      />
      {isLoading ? (
        <LabelShimmer
          label={label}
          secondaryLabel={secondaryLabel}
          labelStyle={expandableBadgeStylesheet.label}
          secondaryLabelStyle={restingSecondaryLabelStyle}
          renderQualifier={renderQualifier}
          qualifierStyle={expandableBadgeStylesheet.qualifier}
          qualifierTextStyle={expandableBadgeStylesheet.secondaryText}
          measurements={measuring.measurements}
        />
      ) : null}
    </View>
  );
}

// HACK: lucide ships every icon inside a 24×24 viewBox where the path
// doesn't touch the edges — there's per-icon internal padding. The layout
// already places the SVG element's box on the rail, but the visible glyph
// inside the SVG sits inset by a few pixels (and the inset amount differs
// per icon — chevron-right paints only in the right half of its viewBox,
// regular tool icons paint roughly the full viewBox minus ~1 unit margin).
//
// Lucide has no viewBox knob, so the only way to nudge the visible glyph
// flush with the rail is a per-icon negative margin. Cosmetic; not exact —
// every lucide icon has slightly different padding and we're not measuring
// each one. Two buckets is the compromise:
//   - LUCIDE_TOOL_ICON_NUDGE_LEFT: regular tool icons (path mostly fills
//     the viewBox); needs ~1px left shift.
//   - LUCIDE_CHEVRON_NUDGE_LEFT: chevron-right (path in right half of
//     viewBox, and drawn larger than the tool icons); needs ~4px left shift.
// If we ever want this exact, the principled fix is a custom <Svg> wrapper
// with a tight viewBox per icon — see option (2) in the design discussion.
const LUCIDE_TOOL_ICON_NUDGE_LEFT: ViewStyle = { marginLeft: -1 };
const LUCIDE_CHEVRON_NUDGE_LEFT: ViewStyle = { marginLeft: -4 };
// 1.3× the 12px tool icons. The chevron takes its size and direction from the icon itself because a
// scale or rotate transform inside a scroll view stops GPUI from compositing its scroll layer.
const DISCLOSURE_CHEVRON_SIZE = 15.6;

function renderExpandableBadgeIcon({
  isError,
  isActive,
  ThemedIcon,
}: {
  isError: boolean;
  isActive: boolean;
  ThemedIcon: ComponentType<{ size?: number; uniProps?: typeof foregroundColorMapping }> | null;
}): ReactNode {
  if (isError) {
    return (
      <View style={LUCIDE_TOOL_ICON_NUDGE_LEFT}>
        <ThemedTriangleAlertIcon size={12} opacity={0.8} uniProps={destructiveColorMapping} />
      </View>
    );
  }
  if (ThemedIcon) {
    return (
      <View style={LUCIDE_TOOL_ICON_NUDGE_LEFT}>
        <ThemedIcon
          size={12}
          uniProps={isActive ? foregroundColorMapping : mutedForegroundColorMapping}
        />
      </View>
    );
  }
  return null;
}

function renderExpandableBadgeIconSlot({
  showChevron,
  isExpanded,
  iconNode,
}: {
  showChevron: boolean;
  isExpanded: boolean;
  iconNode: ReactNode;
}): ReactNode {
  if (showChevron) {
    const Chevron = isExpanded ? ThemedChevronDownIcon : ThemedChevronRightIcon;
    return (
      <View style={LUCIDE_CHEVRON_NUDGE_LEFT}>
        <Chevron size={DISCLOSURE_CHEVRON_SIZE} uniProps={foregroundColorMapping} />
      </View>
    );
  }
  return iconNode;
}

function useDetailWheelPropagationBlocker(input: {
  detailWrapperRef: React.RefObject<View | null>;
  enabled: boolean;
}): void {
  const { detailWrapperRef, enabled } = input;
  useEffect(() => {
    if (!enabled) {
      return () => {};
    }
    const rawRef: unknown = detailWrapperRef.current;
    if (!(rawRef instanceof HTMLElement)) {
      return () => {};
    }
    const node = rawRef;
    const stopWheelPropagation = (event: WheelEvent) => {
      if (shouldStopDetailWheelPropagation(node, event)) {
        event.stopPropagation();
      }
    };
    node.addEventListener("wheel", stopWheelPropagation, { passive: true });
    return () => {
      node.removeEventListener("wheel", stopWheelPropagation);
    };
  }, [detailWrapperRef, enabled]);
}

export const ExpandableBadge = memo(function ExpandableBadge({
  label,
  style,
  secondaryLabel,
  renderQualifier,
  icon,
  isExpanded,
  onToggle,
  onOpenFile,
  onFileContextMenu,
  renderDetails,
  isLoading: saysLoading = false,
  isError = false,
  isLastInSequence = false,
  disableOuterSpacing,
  borderlessWhenExpanded = false,
  testID,
}: ExpandableBadgeProps) {
  const { t } = useTranslation();
  const isLoading = useIsReallyRunning(saysLoading);
  const resolvedDisableOuterSpacing = useDisableOuterSpacing(disableOuterSpacing);
  const { finePointer } = usePointerCapabilities();
  const [isHovered, setIsHovered] = useState(false);
  const [isOpenFileHovered, setIsOpenFileHovered] = useState(false);
  const [isPressed, setIsPressed] = useState(false);
  const isInteractive = Boolean(onToggle);
  const hasDetailContent = Boolean(renderDetails);
  const detailContent = hasDetailContent && isExpanded ? renderDetails?.() : null;
  const detailWrapperRef = useRef<View | null>(null);

  const handleHoverIn = useCallback(() => setIsHovered(true), []);
  const handleHoverOut = useCallback(() => {
    setIsHovered(false);
    setIsPressed(false);
  }, []);
  const handlePressIn = useCallback(() => setIsPressed(true), []);
  const handlePressOut = useCallback(() => setIsPressed(false), []);
  const handleOpenFilePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation?.();
      onOpenFile?.();
    },
    [onOpenFile],
  );
  const handleOpenFileHoverIn = useCallback(() => setIsOpenFileHovered(true), []);
  const handleOpenFileHoverOut = useCallback(() => setIsOpenFileHovered(false), []);
  const handleFileContextMenu = useCallback(
    (event: {
      preventDefault: () => void;
      stopPropagation: () => void;
      pageX: number;
      pageY: number;
    }) => {
      event.preventDefault();
      event.stopPropagation();
      onFileContextMenu?.({ x: event.pageX, y: event.pageY });
    },
    [onFileContextMenu],
  );
  const handleFileLongPress = useCallback(
    (event: GestureResponderEvent) => {
      onFileContextMenu?.({ x: event.nativeEvent.pageX, y: event.nativeEvent.pageY });
    },
    [onFileContextMenu],
  );

  useDetailWheelPropagationBlocker({
    detailWrapperRef,
    enabled: !isNative && isExpanded && hasDetailContent,
  });

  const containerStyle = useMemo(
    () => [
      expandableBadgeStylesheet.container,
      !resolvedDisableOuterSpacing &&
        (isLastInSequence
          ? expandableBadgeStylesheet.containerLastInSequence
          : expandableBadgeStylesheet.containerSpacing),
      style,
    ],
    [isLastInSequence, resolvedDisableOuterSpacing, style],
  );

  const pressableStyle = useMemo(
    () => [
      expandableBadgeStylesheet.pressable,
      isPressed && isInteractive ? expandableBadgeStylesheet.pressablePressed : null,
      isExpanded && expandableBadgeStylesheet.pressableExpanded,
      isExpanded &&
        (borderlessWhenExpanded
          ? expandableBadgeStylesheet.pressableExpandedDetached
          : expandableBadgeStylesheet.pressableExpandedAttached),
    ],
    [borderlessWhenExpanded, isExpanded, isInteractive, isPressed],
  );

  const detailWrapperStyle = useMemo(
    () => [
      expandableBadgeStylesheet.detailWrapper,
      borderlessWhenExpanded && expandableBadgeStylesheet.detailWrapperBorderless,
    ],
    [borderlessWhenExpanded],
  );

  const accessibilityState = useMemo(
    () => (isInteractive ? { expanded: isExpanded } : undefined),
    [isExpanded, isInteractive],
  );

  const isActive = isHovered || isExpanded;

  const labelStyle = useMemo(
    () => [
      expandableBadgeStylesheet.label,
      !secondaryLabel && expandableBadgeStylesheet.labelShrinkable,
      isActive && expandableBadgeStylesheet.labelActive,
      isLoading && expandableBadgeStylesheet.labelLoading,
    ],
    [isActive, isLoading, secondaryLabel],
  );

  // The title and the qualifier share this; the title only adds its margin.
  const secondaryTextStyle = useMemo(
    () => [
      expandableBadgeStylesheet.secondaryText,
      isActive && expandableBadgeStylesheet.secondaryTextActive,
    ],
    [isActive],
  );

  const secondaryLabelStyle = useMemo(
    () => [...secondaryTextStyle, expandableBadgeStylesheet.secondaryLabel],
    [secondaryTextStyle],
  );

  const qualifierPaint = useMemo<QualifierPaint>(
    () => ({
      textStyle: secondaryTextStyle,
      iconColorMapping: isActive ? foregroundColorMapping : foregroundMutedColorMapping,
    }),
    [isActive, secondaryTextStyle],
  );

  const ThemedIcon = useMemo(() => (icon ? withUnistyles(icon) : null), [icon]);
  const iconNode = renderExpandableBadgeIcon({ isError, isActive, ThemedIcon });
  const iconSlotNode = renderExpandableBadgeIconSlot({
    showChevron: isInteractive && isActive,
    isExpanded,
    iconNode,
  });

  const pressHandlers = isInteractive
    ? {
        onPress: onToggle,
        onPressIn: handlePressIn,
        onPressOut: handlePressOut,
        accessibilityRole: "button" as const,
      }
    : {};

  const allowsBadgePointerHover = finePointer || isWeb;

  return (
    <View
      style={containerStyle}
      testID={testID}
      onPointerEnter={allowsBadgePointerHover ? handleHoverIn : undefined}
      onPointerLeave={allowsBadgePointerHover ? handleHoverOut : undefined}
    >
      <View style={[pressableStyle, expandableBadgeStylesheet.headerRow]}>
        <Pressable
          {...pressHandlers}
          {...buildFileContextMenuProps({
            onFileContextMenu,
            onLongPress: handleFileLongPress,
            onContextMenu: handleFileContextMenu,
          })}
          disabled={!isInteractive}
          accessibilityState={accessibilityState}
          style={expandableBadgeStylesheet.disclosureButton}
        >
          <View style={expandableBadgeStylesheet.iconBadge}>{iconSlotNode}</View>
          <ExpandableBadgeLabelRow
            label={label}
            labelStyle={labelStyle}
            secondaryLabel={secondaryLabel}
            secondaryLabelStyle={secondaryLabelStyle}
            renderQualifier={renderQualifier}
            qualifierPaint={qualifierPaint}
            isLoading={isLoading}
          />
        </Pressable>
        {onOpenFile && isHovered ? (
          <Pressable
            onPress={handleOpenFilePress}
            onHoverIn={handleOpenFileHoverIn}
            onHoverOut={handleOpenFileHoverOut}
            accessibilityRole="button"
            accessibilityLabel={t("message.actions.openFile")}
            testID="tool-call-open-file"
            style={expandableBadgeStylesheet.openFileButton}
            hitSlop={6}
          >
            <ThemedFileSymlinkIcon
              size={14}
              uniProps={isOpenFileHovered ? foregroundColorMapping : foregroundMutedColorMapping}
            />
          </Pressable>
        ) : null}
      </View>
      {detailContent ? (
        <View ref={detailWrapperRef} style={detailWrapperStyle}>
          {detailContent}
        </View>
      ) : null}
    </View>
  );
}, areExpandableBadgePropsEqual);

// Long press on native; right click, or a phone browser's long press, on web.
function buildFileContextMenuProps<TLongPress, TContextMenu>(input: {
  onFileContextMenu: ExpandableBadgeProps["onFileContextMenu"];
  onLongPress: TLongPress;
  onContextMenu: TContextMenu;
}): { onLongPress?: TLongPress; onContextMenu?: TContextMenu } {
  if (!input.onFileContextMenu) {
    return {};
  }
  return isNative ? { onLongPress: input.onLongPress } : { onContextMenu: input.onContextMenu };
}

function areExpandableBadgePropsEqual(previous: ExpandableBadgeProps, next: ExpandableBadgeProps) {
  if (previous.label !== next.label) return false;
  if (previous.secondaryLabel !== next.secondaryLabel) return false;
  if (previous.renderQualifier !== next.renderQualifier) return false;
  if (previous.icon !== next.icon) return false;
  if (previous.isExpanded !== next.isExpanded) return false;
  if (previous.style !== next.style) return false;
  if (previous.isLoading !== next.isLoading) return false;
  if (previous.isError !== next.isError) return false;
  if (previous.isLastInSequence !== next.isLastInSequence) return false;
  if (previous.disableOuterSpacing !== next.disableOuterSpacing) return false;
  if (previous.borderlessWhenExpanded !== next.borderlessWhenExpanded) return false;
  if (previous.testID !== next.testID) return false;
  if (previous.onToggle !== next.onToggle) return false;
  if (previous.onOpenFile !== next.onOpenFile) return false;
  if (previous.onFileContextMenu !== next.onFileContextMenu) return false;
  if (previous.renderDetails !== next.renderDetails) return false;
  return true;
}

interface ToolCallProps {
  serverId?: string;
  toolName: string;
  mcp?: McpToolIdentity;
  args?: unknown;
  result?: unknown;
  error?: unknown;
  status: "executing" | "running" | "completed" | "failed" | "canceled";
  detail?: ToolCallDetail;
  cwd?: string;
  metadata?: Record<string, unknown>;
  isLastInSequence?: boolean;
  disableOuterSpacing?: boolean;
  onInlineDetailsExpandedChange?: (expanded: boolean) => void;
  onOpenFilePath?: (filePath: string) => void;
  defaultExpanded?: boolean;
  forceInline?: boolean;
  maxDetailHeight?: number;
  itemId: string;
  /** Shown as its own row rather than inside a tool call group. */
  standalone?: boolean;
}

export const ToolCall = memo(function ToolCall({
  serverId,
  toolName,
  mcp,
  args,
  result,
  error,
  status,
  detail,
  cwd,
  metadata,
  isLastInSequence = false,
  disableOuterSpacing,
  onInlineDetailsExpandedChange,
  onOpenFilePath,
  defaultExpanded,
  forceInline = false,
  maxDetailHeight = 400,
  itemId,
  standalone = true,
}: ToolCallProps) {
  const { openToolCall } = useToolCallSheet();
  const { expanded: isExpanded, toggle: toggleExpanded } = useToolCallExpanded({
    callId: itemId,
    defaultExpanded: defaultExpanded ?? false,
    standalone,
  });

  const isMobile = useIsCompactFormFactor();
  const shouldRenderInline = !isMobile || forceInline;
  const hold = useDisclosureHold();

  const effectiveDetail = useMemo<ToolCallDetail | undefined>(() => {
    if (detail) {
      return detail;
    }
    if (args !== undefined || result !== undefined) {
      return {
        type: "unknown",
        input: args ?? null,
        output: result ?? null,
      };
    }
    return undefined;
  }, [detail, args, result]);

  const presentation = useToolCallPresentation({
    serverId,
    toolName,
    mcp,
    status,
    error: error ?? null,
    detail: effectiveDetail,
    metadata,
    cwd,
  });
  const handleOpenFile = useMemo(() => {
    const openFilePath = presentation.openFilePath;
    if (!openFilePath || !onOpenFilePath) {
      return undefined;
    }
    return () => onOpenFilePath(openFilePath);
  }, [presentation.openFilePath, onOpenFilePath]);
  const filePathMenuPaths = useFilePathMenuPaths({
    serverId: serverId ?? "",
    workspaceRoot: cwd ?? "",
    path: presentation.openFilePath,
  });

  const handleToggle = useCallback(() => {
    if (!shouldRenderInline) {
      openToolCall({
        itemId,
        cwd,
        serverId,
        call: { toolName, mcp, status, error, detail: effectiveDetail, metadata },
      });
    } else {
      hold(toggleExpanded);
    }
  }, [
    hold,
    shouldRenderInline,
    toggleExpanded,
    openToolCall,
    itemId,
    cwd,
    serverId,
    toolName,
    mcp,
    status,
    error,
    effectiveDetail,
    metadata,
  ]);

  useEffect(() => {
    if (!onInlineDetailsExpandedChange) {
      return;
    }
    if (!shouldRenderInline) {
      onInlineDetailsExpandedChange(false);
      return;
    }
    onInlineDetailsExpandedChange(isExpanded);
  }, [isExpanded, shouldRenderInline, onInlineDetailsExpandedChange]);

  useEffect(() => {
    if (!onInlineDetailsExpandedChange) {
      return () => {};
    }
    return () => {
      onInlineDetailsExpandedChange(false);
    };
  }, [onInlineDetailsExpandedChange]);

  // Render inline details for desktop
  const renderDetails = useCallback(() => {
    if (!shouldRenderInline) return null;
    return (
      <ToolCallDetailsContent
        borderless
        toolName={toolName}
        mcp={mcp}
        detail={presentation.detail}
        errorText={presentation.errorText}
        maxHeight={maxDetailHeight}
        showLoadingSkeleton={presentation.isLoadingDetails}
      />
    );
  }, [
    shouldRenderInline,
    toolName,
    mcp,
    presentation.detail,
    presentation.errorText,
    presentation.isLoadingDetails,
    maxDetailHeight,
  ]);

  if (presentation.isPlan && effectiveDetail?.type === "plan") {
    return (
      <PlanCard
        text={effectiveDetail.text}
        outcome={presentation.planOutcome}
        testID="timeline-plan-card"
        disableOuterSpacing={disableOuterSpacing}
      />
    );
  }

  const renderBadge = (onFileContextMenu?: (point: { x: number; y: number }) => void) => (
    <ExpandableBadge
      testID="tool-call-badge"
      label={presentation.displayName}
      secondaryLabel={isMobile ? presentation.narrowSummary : presentation.summary}
      renderQualifier={presentation.renderQualifier}
      icon={presentation.icon}
      isExpanded={shouldRenderInline && isExpanded}
      onToggle={presentation.canOpenDetails ? handleToggle : undefined}
      onOpenFile={handleOpenFile}
      onFileContextMenu={onFileContextMenu}
      renderDetails={presentation.canOpenDetails && shouldRenderInline ? renderDetails : undefined}
      isLoading={status === "running" || status === "executing"}
      isError={status === "failed"}
      isLastInSequence={isLastInSequence}
      disableOuterSpacing={disableOuterSpacing}
    />
  );

  if (serverId && filePathMenuPaths) {
    return (
      <FilePathMenu serverId={serverId} workspaceRoot={cwd ?? ""} paths={filePathMenuPaths}>
        {renderBadge}
      </FilePathMenu>
    );
  }
  return renderBadge();
}, areToolCallPropsEqual);

function areToolCallPropsEqual(previous: ToolCallProps, next: ToolCallProps) {
  if (previous.toolName !== next.toolName) return false;
  if (previous.mcp !== next.mcp) return false;
  if (previous.serverId !== next.serverId) return false;
  if (previous.args !== next.args) return false;
  if (previous.result !== next.result) return false;
  if (previous.error !== next.error) return false;
  if (previous.status !== next.status) return false;
  if (previous.detail !== next.detail) return false;
  if (previous.cwd !== next.cwd) return false;
  if (previous.metadata !== next.metadata) return false;
  if (previous.isLastInSequence !== next.isLastInSequence) return false;
  if (previous.disableOuterSpacing !== next.disableOuterSpacing) return false;
  if (previous.onOpenFilePath !== next.onOpenFilePath) return false;
  if (previous.defaultExpanded !== next.defaultExpanded) return false;
  if (previous.forceInline !== next.forceInline) return false;
  if (previous.maxDetailHeight !== next.maxDetailHeight) return false;
  if (previous.itemId !== next.itemId) return false;
  if (previous.standalone !== next.standalone) return false;
  return true;
}
