import {
  Fragment,
  useEffect,
  memo,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Alert, Platform } from "react-native";
import { router } from "expo-router";
import { decodeString } from "micromark-util-decode-string";
import {
  EnrichedMarkdownText,
  type LinkLongPressEvent,
  type LinkPressEvent,
  type MarkdownStyle,
} from "react-native-enriched-markdown";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import {
  useAssistantFileLinkActions,
  useAssistantFileLinkEnvironment,
  type AssistantFileLinkSource,
} from "@/assistant-file-links";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useLeavePluginOverlay } from "@/plugins/overlay-leave";
import { matchCommandLink, useAgentCommandHints, type CommandHints } from "@/agent-commands";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { classifyLink } from "@getpaseo/protocol/link-classification";
import { pluginOverviewUrl } from "@getpaseo/protocol/plugin-overview";
import { openExternalUrl } from "@/utils/open-external-url";
import type { MarkdownMatcherPattern } from "@/markdown-matchers/pattern";
import { useOptionalToast } from "@/contexts/toast-context";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import type { Theme } from "@/styles/theme";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative, isWeb } from "@/constants/platform";
import { useSaveFileLinkOffline } from "@/offline-files/use-save-offline";
import { useSavedLinkCopy, type SavedLinkCopy } from "@/offline-files/use-saved-link-copy";
import { getFileNameFromPath } from "@/attachments/utils";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { buildSavedFileRoute } from "@/utils/host-routes";
import { formatTimeAgo } from "@/utils/time";
import { MARKDOWN_BLOCK_GAP } from "@/styles/density";
import { findMarkStyle, markMarkdownSource } from "@/utils/text-mark";
import type { ChatFindMark } from "@/agent-stream/chat-find/types";
import { MarkdownBlockStack } from "./block-stack";
import {
  LinkMenu,
  useLinkMenuLongPress,
  type LinkMenuSubject,
  type LinkMenuWorkspace,
} from "./link-menu";
import { WEB_RENDERERS } from "./renderers";
import { createMarkdownStyles, IMAGE_BOX_HEIGHT } from "./styles";
import {
  PENDING_MARKDOWN_IMAGE,
  type MarkdownDestinations,
  type PreparedMarkdownSource,
} from "./source";
import {
  createStreamingMarkdownSplitter,
  type StreamingMarkdownSplit,
  createStreamingMarkdownStabilizer,
  PENDING_MARKDOWN_LINK,
} from "./streaming";
import { MarkdownStackItem } from "./stack-item";
import {
  finalizeImageFreeMarkdownSource,
  retainEphemeralMarkdownOccurrence,
  usePreparedMarkdownSource,
  useResolvedMarkdownImages,
  type MarkdownImageContext,
  type ResolvedMarkdownSource,
} from "./images";
import { useChatNoteContextMenuItems } from "@/chat-notes/context";
import { useMarkdownOccurrenceContext } from "./occurrence-context";
import { MarkdownImageSizesContext } from "./image-sizes";

import { drawRunnableFence, drawRunnableTaggedFence } from "@/code-run/fence";
import { mayHaveFenceOption } from "@/code-run/target";
import { useCodeRunScope } from "@/code-run/scope";
import type { ReplyPicture } from "@/markup/pair";
import { usePictureMarkUp } from "@/markup/use-picture-mark-up";
import { CodeFenceDocument, useCodeFenceSegments, type DrawPlainFence } from "./fence";
import { HostMarkdownMatchersContext } from "./host-matchers";
import { LinkModeContext, type LinkMode } from "./link-mode";

export type { MarkdownDestinations };
export type MarkdownSoftBreaks = "break" | "join";

/** Extra links in prose, supplied by whoever renders the Markdown. Paseo's own links win. */
export interface MarkdownMatchers {
  /** Recognized in this order. Pass a stable array. */
  readonly patterns: readonly MarkdownMatcherPattern[];
  /** What pressing `matchedText` does, or null when none of the matchers owns it. */
  pressFor(matchedText: string): MarkdownMatcherPress | null;
  /**
   * Replaces the static `linkVariants`, whose entry would match any text first. Absent when every
   * match looks like a link.
   */
  linkVariants?(options: MarkdownLinkVariantOptions): MarkdownLinkVariants;
}

/** `leave` closes the plugin overlay the pressed link is in, for a press that goes elsewhere. */
export type MarkdownMatcherPress = (leave: () => void) => void | Promise<void>;

export type MarkdownLinkVariants = NonNullable<MarkdownStyle["linkVariants"]>;

export interface MarkdownLinkVariantOptions {
  theme: Theme;
  /** The color of the surrounding prose. */
  proseColor: string;
  /** From the prepared Markdown source. Paseo's own links keep the link look. */
  builtInLinkPattern: string;
}

const ThemedMarkdown = withUnistyles(EnrichedMarkdownText);
const MD4C_FLAGS = { latexMath: true, hardSoftBreaks: true, admonitions: true };
const JOINED_SOFT_BREAKS_MD4C_FLAGS = { ...MD4C_FLAGS, hardSoftBreaks: false };
// A search mark is drawn as `==highlight==`, so the flag is on only while a mark shows: authored
// `==` stays plain text the rest of the time.
const MARKED_MD4C_FLAGS = { ...MD4C_FLAGS, highlight: true };
const MARKED_JOINED_SOFT_BREAKS_MD4C_FLAGS = { ...JOINED_SOFT_BREAKS_MD4C_FLAGS, highlight: true };

function pickMd4cFlags(softBreaks: MarkdownSoftBreaks, marked: boolean) {
  if (softBreaks === "join") {
    return marked ? MARKED_JOINED_SOFT_BREAKS_MD4C_FLAGS : JOINED_SOFT_BREAKS_MD4C_FLAGS;
  }
  return marked ? MARKED_MD4C_FLAGS : MD4C_FLAGS;
}

const markdownStyle =
  ({ compact, muted, blockGap }: { compact: boolean; muted: boolean; blockGap: number }) =>
  (theme: Theme) =>
    createMarkdownStyles(theme, {
      compact,
      muted,
      blockGap,
    });
const regularCompactLayoutStyle = markdownStyle({
  compact: false,
  muted: false,
  blockGap: MARKDOWN_BLOCK_GAP.compact,
});
const regularWideLayoutStyle = markdownStyle({
  compact: false,
  muted: false,
  blockGap: MARKDOWN_BLOCK_GAP.wide,
});
const compactCompactLayoutStyle = markdownStyle({
  compact: true,
  muted: false,
  blockGap: MARKDOWN_BLOCK_GAP.compact,
});
const compactWideLayoutStyle = markdownStyle({
  compact: true,
  muted: false,
  blockGap: MARKDOWN_BLOCK_GAP.wide,
});
const compactMutedCompactLayoutStyle = markdownStyle({
  compact: true,
  muted: true,
  blockGap: MARKDOWN_BLOCK_GAP.compact,
});
const compactMutedWideLayoutStyle = markdownStyle({
  compact: true,
  muted: true,
  blockGap: MARKDOWN_BLOCK_GAP.wide,
});

function pickMarkdownStyle({
  compact,
  muted,
  isCompactLayout,
}: {
  compact: boolean;
  muted: boolean;
  isCompactLayout: boolean;
}) {
  if (!compact) return isCompactLayout ? regularCompactLayoutStyle : regularWideLayoutStyle;
  if (muted) {
    return isCompactLayout ? compactMutedCompactLayoutStyle : compactMutedWideLayoutStyle;
  }
  return isCompactLayout ? compactCompactLayoutStyle : compactWideLayoutStyle;
}

type MarkdownStyleProps = ReturnType<typeof createMarkdownStyles>;

/** The style with the search mark at this step of its fade. */
function withFindMarkStyle(
  base: (theme: Theme) => MarkdownStyleProps,
  opacity: number,
): (theme: Theme) => MarkdownStyleProps {
  return (theme) => {
    const style = base(theme);
    return {
      ...style,
      markdownStyle: {
        ...style.markdownStyle,
        highlight: findMarkStyle(theme.colors, opacity),
      },
    };
  };
}

/**
 * The style that lets the native library fit each picture's box to the size in its file. Until then,
 * or when a size is not known, the fixed box holds the place, so nothing moves when it loads.
 */
function withMeasuredPictures(
  base: (theme: Theme) => MarkdownStyleProps,
): (theme: Theme) => MarkdownStyleProps {
  return (theme) => {
    const style = base(theme);
    const image = { ...style.markdownStyle.image, maxHeight: IMAGE_BOX_HEIGHT };
    return { ...style, markdownStyle: { ...style.markdownStyle, image } };
  };
}

function useTextStyle(
  base: (theme: Theme) => MarkdownStyleProps,
  {
    fitPictures,
    marked,
    markOpacity,
  }: { fitPictures: boolean; marked: boolean; markOpacity: number },
) {
  return useMemo(() => {
    const style = fitPictures ? withMeasuredPictures(base) : base;
    return marked ? withFindMarkStyle(style, markOpacity) : style;
  }, [base, fitPictures, marked, markOpacity]);
}

/** The caller's matchers, or else those the surface registered for this host. */
function useActiveMatchers(matchers: MarkdownMatchers | undefined, serverId: string | undefined) {
  const surface = useContext(HostMarkdownMatchersContext);
  if (matchers) return matchers;
  return surface && surface.serverId === serverId ? surface.matchers : undefined;
}

/** `style`, with its link variants replaced when a matcher draws its own. */
function useMatcherStyle(
  style: ReturnType<typeof pickMarkdownStyle>,
  matchers: MarkdownMatchers | undefined,
  builtInLinkPattern: string,
) {
  return useMemo(() => {
    if (!matchers?.linkVariants) return style;
    return (theme: Theme) => {
      const styles = style(theme);
      const linkVariants = matchers.linkVariants?.({
        theme,
        proseColor: styles.markdownStyle.paragraph.color,
        builtInLinkPattern,
      });
      return { ...styles, markdownStyle: { ...styles.markdownStyle, linkVariants } };
    };
  }, [style, matchers, builtInLinkPattern]);
}

export interface MarkdownRendererProps extends MarkdownImageContext {
  text: string;
  compact?: boolean;
  /** Muted text colour. Compact surfaces only. */
  muted?: boolean;
  selectable?: boolean;
  streaming?: boolean;
  agentCommands?: boolean;
  /**
   * Which link and image destinations are allowed.
   * - `"host"` (default): host/workspace file links, host images, and web URLs.
   * - `"https"`: absolute `https://` links and images only; never reads host files or recognizes local paths.
   */
  destinations?: MarkdownDestinations;
  /** Recognize workspace forge references such as `#123` when a forge context is present. Defaults to `true`. */
  forgeShorthand?: boolean;
  /** Whether single newlines inside a paragraph break the line (`"break"`, default) or join into one line (`"join"`). */
  softBreaks?: MarkdownSoftBreaks;
  /**
   * When the message was written, in ms. A file link then opens the copy saved on this device
   * after that time instead of fetching the file again (`offline-files/link-copy.ts`).
   */
  messageAt?: number;
  /**
   * Matches get no link menu. Omit to use the matchers of the host's plugins, inside a
   * `PluginMarkdownSurface`.
   */
  matchers?: MarkdownMatchers;
  /** Stable occurrence identity for workspace image acquisitions across virtualization remounts. */
  occurrenceKey?: string;
  /** Words a search result jumped to, marked until the mark fades (native). */
  findMark?: ChatFindMark | null;
}

const savedCopyRoute = ({ file, lineStart, lineEnd }: SavedLinkCopy) =>
  buildSavedFileRoute({ serverId: file.serverId, path: file.path, lineStart, lineEnd });

const WHOLE_MESSAGE: StreamingMarkdownSplit = {
  head: [],
  tail: { text: "", continuesList: false },
};

/** All Markdown surfaces share the same engine and source adaptation. */
export const MarkdownRenderer = memo(function MarkdownRenderer(props: MarkdownRendererProps) {
  const splitRef = useRef<ReturnType<typeof createStreamingMarkdownSplitter> | null>(null);
  const stabilizeTailRef = useRef<
    ReturnType<typeof createStreamingMarkdownStabilizer>["stabilize"] | null
  >(null);
  // Head and tail are one message: an image keeps its acquisition when its block moves into the head.
  const ownOccurrence = useId();
  const occurrenceContext = useMarkdownOccurrenceContext();
  const stableOccurrence = props.occurrenceKey ?? occurrenceContext.occurrenceKey;
  const isEphemeral = stableOccurrence === undefined || occurrenceContext.ephemeral === true;
  const imageOccurrence = stableOccurrence ?? ownOccurrence;
  useEffect(
    () => (isEphemeral ? retainEphemeralMarkdownOccurrence(imageOccurrence) : undefined),
    [imageOccurrence, isEphemeral],
  );
  const Part = props.agentCommands ? CommandMarkdownPart : MarkdownPart;
  const { head, tail } = props.streaming
    ? (splitRef.current ??= createStreamingMarkdownSplitter())(props.text)
    : WHOLE_MESSAGE;
  // Without a head, the whole message is the first part.
  const parts =
    head.length === 0
      ? [{ text: props.text, continuesList: false, streaming: props.streaming }]
      : head.map((part) => ({ ...part, streaming: false }));
  const stableTail =
    head.length === 0
      ? ""
      : (stabilizeTailRef.current ??= createStreamingMarkdownStabilizer().stabilize)(tail.text);
  // The first part stays mounted from the first streamed frame to the completed message, so
  // completion and every boundary move re-render it instead of replacing it. That needs the same
  // children shape in every render: the parts, then the tail slot. Sealed head parts keep their
  // text, so they do not render again. A part is keyed by where it starts in the message, which
  // never changes while it streams.
  let partStart = 0;
  return (
    <MarkdownBlockStack>
      {parts.map((part) => {
        const start = partStart;
        partStart += part.text.length;
        return (
          <MarkdownStackItem key={start} continuesList={part.continuesList}>
            <Part
              {...props}
              text={part.text}
              streaming={part.streaming}
              imageOccurrence={imageOccurrence}
              ephemeralOccurrence={isEphemeral}
            />
          </MarkdownStackItem>
        );
      })}
      {stableTail.trim().length > 0 ? (
        <MarkdownStackItem key="tail" continuesList={tail.continuesList}>
          <Part
            {...props}
            text={stableTail}
            revealedText={props.text}
            streaming
            preStabilized
            imageOccurrence={imageOccurrence}
            ephemeralOccurrence={isEphemeral}
          />
        </MarkdownStackItem>
      ) : null}
    </MarkdownBlockStack>
  );
});

interface MarkdownPartProps extends MarkdownRendererProps {
  preStabilized?: boolean;
  /** The message as it has arrived, for a part whose `text` was stabilized. */
  revealedText?: string;
  /** Identity of the message's image acquisitions, shared by its parts. */
  imageOccurrence: string;
  ephemeralOccurrence?: boolean;
}

const CommandMarkdownPart = memo(function CommandMarkdownPart(props: MarkdownPartProps) {
  const commandHints = useAgentCommandHints();
  return <MarkdownPart {...props} commandHints={commandHints} />;
});

type ReadMarkdownLink =
  | { kind: "web"; url: string }
  | { kind: "command"; command: string }
  | { kind: "source"; source: AssistantFileLinkSource }
  | { kind: "matcher"; press: MarkdownMatcherPress }
  | { kind: "inert" };

function linkModeOf({ kind }: ReadMarkdownLink): LinkMode {
  if (kind === "inert") return "inert";
  return kind === "matcher" || kind === "command" ? "press" : "navigate";
}

/** The text view, with the link menu's native gestures. */
function MarkdownText({
  onSavedCopyLongPress,
  ...props
}: ComponentProps<typeof ThemedMarkdown> & {
  markdown: string;
  /** Handles a long press for a link with a saved copy; false leaves it to the link menu. */
  onSavedCopyLongPress?: (event: LinkLongPressEvent) => boolean;
}) {
  const linkMenuGestures = useLinkMenuLongPress(props.markdown);
  const onLinkLongPress = useStableEvent((event: LinkLongPressEvent) => {
    if (onSavedCopyLongPress?.(event)) return;
    linkMenuGestures?.onLinkLongPress(event);
  });
  return (
    <ThemedMarkdown
      {...props}
      {...linkMenuGestures}
      onLinkLongPress={linkMenuGestures ? onLinkLongPress : undefined}
    />
  );
}

function resolveHostMarkdownWorkspaceRoot(
  destinations: MarkdownDestinations,
  imageContext: MarkdownImageContext,
  environment: ReturnType<typeof useAssistantFileLinkEnvironment>,
): string | undefined {
  if (destinations === "https") return undefined;
  const environmentMatchesHost =
    !imageContext.serverId || imageContext.serverId === environment.serverId;
  return (
    imageContext.workspaceRoot ?? (environmentMatchesHost ? environment.workspaceRoot : undefined)
  );
}

export function resolveHostImageContext(
  destinations: MarkdownDestinations,
  imageContext: MarkdownImageContext,
  environment: ReturnType<typeof useAssistantFileLinkEnvironment>,
): MarkdownImageContext {
  if (destinations === "https") return {};
  const environmentMatchesHost =
    !imageContext.serverId || imageContext.serverId === environment.serverId;
  const workspaceRoot = resolveHostMarkdownWorkspaceRoot(destinations, imageContext, environment);
  const client =
    imageContext.client ??
    (environmentMatchesHost && environment.client?.readFileConditional
      ? {
          readFileConditional: environment.client.readFileConditional.bind(environment.client),
        }
      : undefined);
  return {
    ...imageContext,
    serverId: imageContext.serverId ?? environment.serverId,
    workspaceRoot,
    client,
  };
}

function resolveLinkMenuWorkspace(
  environment: ReturnType<typeof useAssistantFileLinkEnvironment>,
  httpsOnly: boolean,
): LinkMenuWorkspace | null {
  if (httpsOnly || !environment.workspaceRoot) return null;
  if (environment.workspace) {
    return { workspace: environment.workspace, workspaceRoot: environment.workspaceRoot };
  }
  if (!environment.serverId) return null;
  return {
    workspace: null,
    serverId: environment.serverId,
    workspaceRoot: environment.workspaceRoot,
  };
}

/** The source with the found words marked. A fading mark changes only its opacity, not the source. */
function useFindMark(markdown: string, mark: ChatFindMark | null) {
  const text = mark?.text ?? null;
  const anyAccent = mark?.anyAccent === true;
  const shownMarkdown = useMemo(
    () => (text === null ? markdown : markMarkdownSource(markdown, text, { anyAccent })),
    [markdown, text, anyAccent],
  );
  return {
    shownMarkdown,
    marked: shownMarkdown !== markdown,
    markOpacity: mark?.opacity ?? 0,
  };
}

/** Shell fences leave the text only where a Run control can work. */
function useRunnableFences(markdown: string): DrawPlainFence | null {
  const canRun = useCodeRunScope() !== null;
  if (!canRun) return null;
  if (!isWeb) return drawRunnableFence;
  return mayHaveFenceOption(markdown) ? drawRunnableTaggedFence : null;
}

interface MarkdownPartBodyProps {
  source: ResolvedMarkdownSource;
  text: string;
  compact: boolean;
  muted: boolean;
  selectable: boolean;
  streaming: boolean;
  httpsOnly: boolean;
  softBreaks: MarkdownSoftBreaks;
  revealedText?: string;
  messageAt: number | undefined;
  findMark: ChatFindMark | null;
  commandHints: CommandHints | null;
  activeForgeShorthand: ReturnType<typeof useForgeShorthand>;
  activeMatchers: MarkdownMatchers | undefined;
  environment: ReturnType<typeof useAssistantFileLinkEnvironment>;
  onImagePress?: (event: { url: string }) => void;
}

function MarkdownPartBody({
  source,
  text,
  compact,
  muted,
  selectable,
  streaming,
  httpsOnly,
  softBreaks,
  revealedText,
  messageAt,
  findMark,
  commandHints,
  activeForgeShorthand,
  activeMatchers,
  environment,
  onImagePress,
}: MarkdownPartBodyProps) {
  const { markdown, imageSources, linkRecognition, linkSource, isBuiltInLink } = source;
  const { builtInLinkPattern, measuredPictures } = source;
  const { shownMarkdown, marked, markOpacity } = useFindMark(markdown, findMark);
  const actions = useAssistantFileLinkActions();
  const { t } = useTranslation();
  const toast = useOptionalToast();
  // Read where the link is drawn: an overlay can open inside the surface that owns the matchers.
  const leaveOverlay = useLeavePluginOverlay();
  // A match at the end of a live reply may still be arriving: `ENG-4`, then `ENG-412`. A match
  // is rendered text, so it is compared with the source's escapes and references decoded.
  const arriving = useMemo(
    () => (streaming && activeMatchers ? decodeString(revealedText ?? text) : null),
    [streaming, activeMatchers, revealedText, text],
  );
  // What a link is, for presenting it, pressing it and its menu alike. A new function whenever
  // an answer can change, so that Web links are drawn again.
  const readLink = useCallback(
    ({ url, sourceType }: LinkPressEvent): ReadMarkdownLink => {
      if (streaming && url === PENDING_MARKDOWN_LINK) return { kind: "inert" };
      const command = commandHints && matchCommandLink(url, sourceType, commandHints.names);
      if (command) return { kind: "command", command };
      const forgeUrl = sourceType === "text" ? activeForgeShorthand?.resolve(url) : null;
      if (forgeUrl) return { kind: "web", url: forgeUrl };
      const matcherPress =
        activeMatchers && sourceType === "text" && !isBuiltInLink(url)
          ? activeMatchers.pressFor(url)
          : null;
      if (matcherPress) {
        if (arriving?.endsWith(url)) return { kind: "inert" };
        return { kind: "matcher", press: matcherPress };
      }
      if (httpsOnly) {
        // The parser still autolinks bare http, www and email text; only https links open.
        const safe = pluginOverviewUrl(url);
        return safe ? { kind: "web", url: safe } : { kind: "inert" };
      }
      return { kind: "source", source: linkSource(url, sourceType) };
    },
    [
      streaming,
      commandHints,
      activeForgeShorthand,
      activeMatchers,
      isBuiltInLink,
      arriving,
      httpsOnly,
      linkSource,
    ],
  );
  const findSavedCopy = useSavedLinkCopy();
  const linkMode = useCallback((link: LinkPressEvent) => linkModeOf(readLink(link)), [readLink]);
  const pressLink = useStableEvent((event: LinkPressEvent) => {
    const link = readLink(event);
    if (link.kind === "web") {
      void openExternalUrl(link.url).catch((error) => {
        console.warn("[MarkdownRenderer] Failed to open external URL", error);
        toast?.error(t("workspace.linkActions.openFailed"));
      });
    } else if (link.kind === "command") {
      commandHints?.insert(link.command);
    } else if (link.kind === "source") {
      const copy = messageAt === undefined ? null : findSavedCopy(link.source, messageAt);
      if (copy && !copy.hostShowsLine) {
        router.push(savedCopyRoute(copy));
        return;
      }
      actions.open(link.source, "preferred");
    } else if (link.kind === "matcher") {
      // Pressed synchronously, so the matcher can still open a browser tab.
      void (async () => link.press(leaveOverlay))().catch((error) => {
        console.warn("[MarkdownRenderer] Markdown matcher press failed", error);
        toast?.error(error instanceof Error ? error.message : String(error));
      });
    }
  });
  const describeLink = useStableEvent((pressed: LinkPressEvent): LinkMenuSubject | null => {
    const link = readLink(pressed);
    const linkWorkspace = resolveLinkMenuWorkspace(environment, httpsOnly);
    const describeUrl = (url: string): LinkMenuSubject | null => {
      const classified = classifyLink(url);
      if (classified.kind === "block") return null;
      return {
        kind: "link",
        linkKind: classified.kind,
        url: classified.url,
        workspace: linkWorkspace,
      };
    };
    if (link.kind === "web") return describeUrl(link.url);
    if (link.kind !== "source") return null;
    const inspection = actions.inspect(link.source);
    if (inspection?.kind === "url") return describeUrl(inspection.url);
    if (!inspection || !linkWorkspace) return null;
    return { kind: "path", source: link.source, inspection, workspace: linkWorkspace };
  });
  // A link with a saved copy offers on long press to open or fetch it again; any other link
  // gets the link menu (`link-menu`). Saving a file for offline use sits in that menu.
  const saveOffline = useSaveFileLinkOffline();
  const longPressLink = useStableEvent(({ url }: LinkLongPressEvent): boolean => {
    const pressed = linkSource(url);
    const copy = messageAt === undefined ? null : findSavedCopy(pressed, messageAt);
    if (copy) {
      const time = formatTimeAgo(new Date(copy.file.savedAt));
      Alert.alert(
        getFileNameFromPath(copy.file.path) ?? url,
        undefined,
        [
          {
            text: t("offlineFiles.openSavedCopy", { time }),
            onPress: () => router.push(savedCopyRoute(copy)),
          },
          {
            text: t("offlineFiles.downloadAgain"),
            // A web link downloads through the browser as a tap did before; a host file is
            // saved again from the host.
            onPress: () => (copy.web ? actions.open(pressed, "preferred") : saveOffline(pressed)),
          },
          {
            text: t("offlineFiles.copyLink"),
            onPress: () => void copyToClipboard(url).then(() => environment.toast?.copied()),
          },
          // Android allows three buttons and closes on a tap outside; iOS needs a Cancel.
          ...(Platform.OS === "ios"
            ? [{ text: t("common.actions.cancel"), style: "cancel" as const }]
            : []),
        ],
        { cancelable: true },
      );
      return true;
    }
    return false;
  });
  // Web offers "Add note" over the browser selection; native has only the selection menu.
  const noteMenuItems = useChatNoteContextMenuItems();
  const contextMenuItems = isWeb ? undefined : noteMenuItems;
  const isCompactLayout = useIsCompactFormFactor();
  const matcherStyle = useMatcherStyle(
    pickMarkdownStyle({ compact, muted, isCompactLayout }),
    activeMatchers,
    builtInLinkPattern,
  );
  const textStyle = useTextStyle(matcherStyle, {
    fitPictures: measuredPictures,
    marked,
    markOpacity,
  });
  const runnableFences = useRunnableFences(shownMarkdown);
  const segments = useCodeFenceSegments(shownMarkdown, streaming, runnableFences);
  return (
    <LinkModeContext.Provider value={linkMode}>
      <LinkMenu describeLink={describeLink}>
        <MarkdownBlockStack imageSources={imageSources}>
          {segments.map((segment, index) =>
            segment.kind === "fence" ? (
              <Fragment key={segment.key}>{segment.element}</Fragment>
            ) : (
              <CodeFenceDocument
                key={segment.key}
                markdown={segment.source}
                streaming={streaming && index === segments.length - 1}
              >
                <MarkdownText
                  markdown={segment.source}
                  uniProps={textStyle}
                  flavor="github"
                  selectable={selectable}
                  md4cFlags={pickMd4cFlags(softBreaks, marked)}
                  linkRecognition={linkRecognition}
                  enableTaskListItemToggle={false}
                  enableLinkPreview={false}
                  enableBlockContextMenu={false}
                  contextMenuItems={contextMenuItems}
                  // JS reveal owns pacing; native fade animation is a separate experiment.
                  streamingAnimation={false}
                  onLinkPress={pressLink}
                  onSavedCopyLongPress={isNative ? longPressLink : undefined}
                  onImagePress={onImagePress}
                  renderers={isWeb ? WEB_RENDERERS : undefined}
                />
              </CodeFenceDocument>
            ),
          )}
        </MarkdownBlockStack>
      </LinkMenu>
    </LinkModeContext.Provider>
  );
}

/** The pictures of this Markdown that show, in reading order. Stable while they stay the same. */
function useShownPictures(
  prepared: PreparedMarkdownSource,
  imageSources: Record<string, string>,
): readonly ReplyPicture[] {
  const urls = new Map(Object.entries(imageSources).map(([url, source]) => [source, url]));
  const pictures = prepared.images.flatMap(({ source, alt }) => {
    const url = urls.get(source) ?? (/^(https?:|data:|blob:)/i.test(source) ? source : null);
    return url ? [{ url, alt }] : [];
  });
  const key = JSON.stringify(pictures);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => pictures, [key]);
}

function MarkdownPartWithImages({
  prepared,
  destinations,
  imageContext,
  imageOccurrence,
  ephemeralOccurrence,
  ...bodyProps
}: Omit<MarkdownPartBodyProps, "source" | "onImagePress"> & {
  prepared: PreparedMarkdownSource;
  destinations: MarkdownDestinations;
  imageContext: MarkdownImageContext;
  imageOccurrence: string;
  ephemeralOccurrence?: boolean;
}) {
  const source = useResolvedMarkdownImages(
    prepared,
    resolveHostImageContext(destinations, imageContext, bodyProps.environment),
    destinations,
    imageOccurrence,
    { ephemeral: ephemeralOccurrence },
  );
  const [image, setImage] = useState<ImageLightboxSource | null>(null);
  const closeImage = useStableEvent(() => setImage(null));
  const pictures = useShownPictures(prepared, source.imageSources);
  const pictureMarkUp = usePictureMarkUp({
    messageAt: bodyProps.messageAt,
    streaming: bodyProps.streaming,
    imageSources: source.imageSources,
    pictures,
    lightbox: image,
    closeLightbox: closeImage,
  });
  const pressImage = useStableEvent(({ url }: { url: string }) => {
    if (url === PENDING_MARKDOWN_IMAGE) return;
    setImage({ type: "uri", uri: url });
  });
  return (
    <>
      <MarkdownImageSizesContext.Provider value={source.imageSizes}>
        <MarkdownPartBody {...bodyProps} source={source} onImagePress={pressImage} />
      </MarkdownImageSizesContext.Provider>
      {image ? (
        <AttachmentLightbox
          source={image}
          onClose={closeImage}
          bottomActions={pictureMarkUp.bottomActions}
          cover={pictureMarkUp.compare}
        />
      ) : null}
    </>
  );
}

const MarkdownPart = memo(function MarkdownPart({
  text,
  compact = false,
  muted = false,
  selectable = true,
  streaming = false,
  preStabilized = false,
  agentCommands: _agentCommands,
  destinations = "host",
  forgeShorthand = true,
  softBreaks = "break",
  matchers,
  revealedText,
  messageAt,
  commandHints = null,
  occurrenceKey: _occurrenceKey,
  imageOccurrence,
  findMark = null,
  ephemeralOccurrence,
  ...imageContext
}: MarkdownPartProps & { commandHints?: CommandHints | null }) {
  const httpsOnly = destinations === "https";
  const environment = useAssistantFileLinkEnvironment();
  const workspaceForgeShorthand = useForgeShorthand();
  const activeForgeShorthand = forgeShorthand ? workspaceForgeShorthand : null;
  const serverId = imageContext.serverId ?? environment.serverId;
  const activeMatchers = useActiveMatchers(matchers, serverId);
  const stabilizerRef = useRef<ReturnType<typeof createStreamingMarkdownStabilizer> | null>(null);
  const stabilizedText = useMemo(() => {
    if (!streaming || preStabilized) return text;
    return (stabilizerRef.current ??= createStreamingMarkdownStabilizer()).stabilize(text);
  }, [streaming, preStabilized, text]);
  const workspaceRoot = resolveHostMarkdownWorkspaceRoot(destinations, imageContext, environment);
  const prepared = usePreparedMarkdownSource(
    stabilizedText,
    workspaceRoot,
    {
      commandNames: commandHints?.names,
      forgeReferencePattern: activeForgeShorthand?.pattern,
      destinations,
      matcherPatterns: activeMatchers?.patterns,
    },
    { streaming },
  );
  const imageFreeSource = useMemo(
    () => (prepared.images.length === 0 ? finalizeImageFreeMarkdownSource(prepared) : null),
    [prepared],
  );
  if (imageFreeSource) {
    return (
      <MarkdownPartBody
        source={imageFreeSource}
        text={text}
        compact={compact}
        muted={muted}
        selectable={selectable}
        streaming={streaming}
        httpsOnly={httpsOnly}
        softBreaks={softBreaks}
        revealedText={revealedText}
        messageAt={messageAt}
        findMark={findMark}
        commandHints={commandHints}
        activeForgeShorthand={activeForgeShorthand}
        activeMatchers={activeMatchers}
        environment={environment}
      />
    );
  }
  return (
    <MarkdownPartWithImages
      prepared={prepared}
      destinations={destinations}
      imageContext={imageContext}
      imageOccurrence={imageOccurrence}
      ephemeralOccurrence={ephemeralOccurrence}
      text={text}
      compact={compact}
      muted={muted}
      selectable={selectable}
      streaming={streaming}
      httpsOnly={httpsOnly}
      softBreaks={softBreaks}
      revealedText={revealedText}
      messageAt={messageAt}
      findMark={findMark}
      commandHints={commandHints}
      activeForgeShorthand={activeForgeShorthand}
      activeMatchers={activeMatchers}
      environment={environment}
    />
  );
});
