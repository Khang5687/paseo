import { useEffect, memo, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { Alert, Platform } from "react-native";
import { router } from "expo-router";
import {
  EnrichedMarkdownText,
  type LinkLongPressEvent,
  type LinkPressEvent,
} from "react-native-enriched-markdown";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import {
  useAssistantFileLinkActions,
  useAssistantFileLinkEnvironment,
  type AssistantFileLinkSource,
} from "@/assistant-file-links";
import { useStableEvent } from "@/hooks/use-stable-event";
import { matchCommandLink, useAgentCommandHints, type CommandHints } from "@/agent-commands";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { classifyLink } from "@getpaseo/protocol/link-classification";
import { pluginOverviewUrl } from "@getpaseo/protocol/plugin-overview";
import { openExternalUrl } from "@/utils/open-external-url";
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
import { PENDING_MARKDOWN_IMAGE, type MarkdownDestinations } from "./source";
import {
  createStreamingMarkdownSplitter,
  type StreamingMarkdownSplit,
  createStreamingMarkdownStabilizer,
  PENDING_MARKDOWN_LINK,
} from "./streaming";
import { MarkdownStackItem } from "./stack-item";
import { MarkdownStreamingContext } from "./streaming-context";
import {
  retainEphemeralMarkdownOccurrence,
  useMarkdownSource,
  type MarkdownImageContext,
} from "./images";
import { useChatNoteContextMenuItems } from "@/chat-notes/context";
import { useMarkdownOccurrenceContext } from "./occurrence-context";
import { MarkdownImageSizesContext } from "./image-sizes";

import { CodeFence, isRunnableShellFence, isRunnableTaggedShellFence } from "@/code-run/fence";
import { useCodeRunScope } from "@/code-run/scope";
import { usePictureMarkUp } from "@/markup/use-picture-mark-up";
import { MermaidFence } from "./fence/mermaid";
import { splitNativeFences, type FenceSegment } from "./fence/segments";

export type { MarkdownDestinations };
export type MarkdownSoftBreaks = "break" | "join";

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
/** Cheap check before parsing: only a message naming a run host or folder splits on web. */
const FENCE_RUN_OPTION = /\b(?:host|cwd)=/;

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
  const [split] = useState(createStreamingMarkdownSplitter);
  const [stabilizeTail] = useState(() => createStreamingMarkdownStabilizer().stabilize);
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
  const { head, tail } = props.streaming ? split(props.text) : WHOLE_MESSAGE;
  // Without a head, the whole message is the first part.
  const parts =
    head.length === 0
      ? [{ text: props.text, continuesList: false, streaming: props.streaming }]
      : head.map((part) => ({ ...part, streaming: false }));
  const stableTail = head.length === 0 ? "" : stabilizeTail(tail.text);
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
  | { kind: "inert" };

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

function resolveHostImageContext(
  destinations: MarkdownDestinations,
  imageContext: MarkdownImageContext,
  environment: ReturnType<typeof useAssistantFileLinkEnvironment>,
): MarkdownImageContext {
  if (destinations === "https") return {};
  const environmentMatchesHost =
    !imageContext.serverId || imageContext.serverId === environment.serverId;
  const client =
    imageContext.client ??
    (environmentMatchesHost && environment.client?.readFileConditional
      ? {
          readFileConditional: environment.client.readFileConditional.bind(environment.client),
        }
      : undefined);
  return {
    workspaceRoot: environmentMatchesHost ? environment.workspaceRoot : undefined,
    serverId: environment.serverId,
    ...imageContext,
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
  const actions = useAssistantFileLinkActions();
  const workspaceForgeShorthand = useForgeShorthand();
  const activeForgeShorthand = forgeShorthand ? workspaceForgeShorthand : null;
  const stabilizerRef = useRef<ReturnType<typeof createStreamingMarkdownStabilizer> | null>(null);
  const stabilizedText = useMemo(() => {
    if (!streaming || preStabilized) return text;
    return (stabilizerRef.current ??= createStreamingMarkdownStabilizer()).stabilize(text);
  }, [streaming, preStabilized, text]);
  const { markdown, imageSources, imageSizes, measuredPictures, linkRecognition, linkSource } =
    useMarkdownSource(
      stabilizedText,
      resolveHostImageContext(destinations, imageContext, environment),
      {
        commandNames: commandHints?.names,
        forgeReferencePattern: activeForgeShorthand?.pattern,
        destinations,
      },
      imageOccurrence,
      { ephemeral: ephemeralOccurrence, streaming },
    );
  const { shownMarkdown, marked, markOpacity } = useFindMark(markdown, findMark);
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const [image, setImage] = useState<ImageLightboxSource | null>(null);
  const findSavedCopy = useSavedLinkCopy();
  // What a link is, for pressing it and for its menu alike.
  const readLink = useStableEvent(({ url, sourceType }: LinkPressEvent): ReadMarkdownLink => {
    if (streaming && url === PENDING_MARKDOWN_LINK) return { kind: "inert" };
    const command = commandHints && matchCommandLink(url, sourceType, commandHints.names);
    if (command) return { kind: "command", command };
    const forgeUrl = sourceType === "text" ? activeForgeShorthand?.resolve(url) : null;
    if (forgeUrl) return { kind: "web", url: forgeUrl };
    if (httpsOnly) {
      // The parser still autolinks bare http, www and email text; only https links open.
      const safe = pluginOverviewUrl(url);
      return safe ? { kind: "web", url: safe } : { kind: "inert" };
    }
    return { kind: "source", source: linkSource(url, sourceType) };
  });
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
    const source = linkSource(url);
    const copy = messageAt === undefined ? null : findSavedCopy(source, messageAt);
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
            onPress: () => (copy.web ? actions.open(source, "preferred") : saveOffline(source)),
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
  const closeImage = useStableEvent(() => setImage(null));
  const pictureMarkUp = usePictureMarkUp({
    messageAt,
    streaming,
    imageSources,
    lightbox: image,
    closeLightbox: closeImage,
  });
  const pressImage = useStableEvent(({ url }: { url: string }) => {
    if (url === PENDING_MARKDOWN_IMAGE || pictureMarkUp.openCompare(url)) return;
    setImage({ type: "uri", uri: url });
  });
  // Web offers "Add note" over the browser selection; native has only the selection menu.
  const noteMenuItems = useChatNoteContextMenuItems();
  const contextMenuItems = isWeb ? undefined : noteMenuItems;
  const isCompactLayout = useIsCompactFormFactor();
  // Shell fences leave the library only where a Run control can work.
  const canRun = useCodeRunScope() !== null;
  const segments = useMemo<FenceSegment[]>(() => {
    if (!isWeb) return splitNativeFences(shownMarkdown, canRun ? isRunnableShellFence : null);
    // The web engine hands a code block only its first info word, so fences naming a run host
    // or folder leave it to keep `host=`/`cwd=`.
    const tagged = canRun && FENCE_RUN_OPTION.test(shownMarkdown);
    return splitNativeFences(shownMarkdown, tagged ? isRunnableTaggedShellFence : null, {
      diagrams: false,
    });
  }, [shownMarkdown, canRun]);
  const baseStyle = pickMarkdownStyle({ compact, muted, isCompactLayout });
  const textStyle = useTextStyle(baseStyle, {
    fitPictures: measuredPictures,
    marked,
    markOpacity,
  });
  return (
    <MarkdownStreamingContext.Provider value={streaming}>
      <MarkdownImageSizesContext.Provider value={imageSizes}>
        <LinkMenu describeLink={describeLink}>
          <MarkdownBlockStack imageSources={imageSources}>
            {segments.map((segment) => {
              const key = `${segment.kind}:${segment.id}`;
              if (segment.kind === "mermaid")
                return <MermaidFence key={key} code={segment.source} />;
              if (segment.kind === "shell")
                return (
                  <CodeFence
                    key={key}
                    code={segment.source}
                    language={segment.language}
                    meta={segment.meta}
                  />
                );
              return (
                <MarkdownText
                  key={key}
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
                  onImagePress={pressImage}
                  renderers={isWeb ? WEB_RENDERERS : undefined}
                />
              );
            })}
          </MarkdownBlockStack>
        </LinkMenu>
      </MarkdownImageSizesContext.Provider>
      {image ? (
        <AttachmentLightbox
          source={image}
          onClose={closeImage}
          bottomAction={pictureMarkUp.bottomAction}
        />
      ) : null}
      {pictureMarkUp.compare}
    </MarkdownStreamingContext.Provider>
  );
});
