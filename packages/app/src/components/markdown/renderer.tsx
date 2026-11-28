import { memo, useMemo, useState, type ComponentProps } from "react";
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
import { pluginOverviewUrl } from "@getpaseo/protocol/plugin-overview";
import { isHttpUrl } from "@/utils/http-url";
import { openExternalUrl } from "@/utils/open-external-url";
import { AttachmentLightbox, type ImageLightboxSource } from "@/components/attachment-lightbox";
import type { Theme } from "@/styles/theme";
import { isNative, isWeb } from "@/constants/platform";
import { useSaveFileLinkOffline } from "@/offline-files/use-save-offline";
import { useSavedLinkCopy } from "@/offline-files/use-saved-link-copy";
import { getFileNameFromPath } from "@/attachments/utils";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { buildSavedFileRoute } from "@/utils/host-routes";
import { formatTimeAgo } from "@/utils/time";
import { density, resolveDensity } from "@/styles/density";
import { MarkdownBlockStack } from "./block-stack";
import { LinkMenu, useLinkMenuLongPress, type LinkMenuSubject } from "./link-menu";
import { WEB_RENDERERS } from "./renderers";
import { createMarkdownStyles } from "./styles";
import { PENDING_MARKDOWN_IMAGE } from "./source";
import { splitStreamingMarkdown } from "./streaming";
import { useMarkdownSource, type MarkdownImageContext } from "./images";
import { useChatNoteContextMenuItems } from "@/chat-notes/context";

import { CodeFence, isRunnableShellFence, isRunnableTaggedShellFence } from "@/code-run/fence";
import { useCodeRunScope } from "@/code-run/scope";
import { MermaidFence } from "./fence/mermaid";
import { splitNativeFences, type FenceSegment } from "./fence/segments";
import { MarkdownStreamingContext } from "./streaming-context";

const ThemedMarkdown = withUnistyles(EnrichedMarkdownText);
const MD4C_FLAGS = { latexMath: false, hardSoftBreaks: true, admonitions: true };
/** Cheap check before parsing: only a message naming a run host or folder splits on web. */
const FENCE_RUN_OPTION = /\b(?:host|cwd)=/;
// A README is written for its forge, where the lines of a paragraph join into one.
const EXTERNAL_MD4C_FLAGS = { ...MD4C_FLAGS, hardSoftBreaks: false };

// Reading the breakpoint here makes Unistyles restyle the text when the layout crosses it.
const markdownStyle =
  (compact: boolean, muted = false) =>
  (theme: Theme, rt: { breakpoint?: string }) =>
    createMarkdownStyles(theme, {
      compact,
      muted,
      blockGap: resolveDensity(rt, density.blockGap),
    });
const regularStyle = markdownStyle(false);
const compactStyle = markdownStyle(true);
const compactMutedStyle = markdownStyle(true, true);

function pickMarkdownStyle(compact: boolean, muted: boolean) {
  if (!compact) return regularStyle;
  return muted ? compactMutedStyle : compactStyle;
}

export interface MarkdownRendererProps extends MarkdownImageContext {
  text: string;
  compact?: boolean;
  /** Muted text colour. Compact surfaces only. */
  muted?: boolean;
  selectable?: boolean;
  streaming?: boolean;
  onLinkPress?: (url: string) => unknown;
  agentCommands?: boolean;
  /**
   * Author-controlled Markdown from outside this host, such as a plugin README: only its https
   * links and images work, nothing is read as a file, forge reference or command, and the lines of
   * a paragraph join as they do on its forge.
   */
  external?: boolean;
  /**
   * When the message was written, in ms. A file link then opens the copy saved on this device
   * after that time instead of fetching the file again (`offline-files/link-copy.ts`).
   */
  messageAt?: number;
}

/** All Markdown surfaces share the same engine and source adaptation. */
export const MarkdownRenderer = memo(function MarkdownRenderer(props: MarkdownRendererProps) {
  const streaming = !isWeb && !!props.streaming;
  // Only completed lines affect block closure. Do not run mdast on every reveal frame.
  const completeLines = streaming ? props.text.slice(0, props.text.lastIndexOf("\n") + 1) : "";
  const boundary = useMemo(
    () => splitStreamingMarkdown(completeLines, true).head.length,
    [completeLines],
  );
  const Part = props.agentCommands ? CommandMarkdownPart : MarkdownPart;
  if (!streaming || boundary === 0) return <Part {...props} />;
  return (
    <MarkdownBlockStack>
      <Part {...props} text={props.text.slice(0, boundary)} />
      <Part {...props} text={props.text.slice(boundary)} />
    </MarkdownBlockStack>
  );
});

const CommandMarkdownPart = memo(function CommandMarkdownPart(props: MarkdownRendererProps) {
  const commandHints = useAgentCommandHints();
  return <MarkdownPart {...props} commandHints={commandHints} />;
});

type ReadMarkdownLink =
  | { kind: "web"; url: string }
  | { kind: "command"; command: string }
  | { kind: "source"; source: AssistantFileLinkSource }
  | { kind: "inert" };

/** The text view, with the long press its menu needs on native. */
function MarkdownText({
  onSavedCopyLongPress,
  ...props
}: ComponentProps<typeof ThemedMarkdown> & {
  markdown: string;
  /** Handles a long press for a link with a saved copy; false leaves it to the link menu. */
  onSavedCopyLongPress?: (event: LinkLongPressEvent) => boolean;
}) {
  const longPress = useLinkMenuLongPress(props.markdown);
  const onLinkLongPress = useStableEvent((event: LinkLongPressEvent) => {
    if (onSavedCopyLongPress?.(event)) return;
    longPress?.onLinkLongPress(event);
  });
  return (
    <ThemedMarkdown
      {...props}
      onTouchStart={longPress?.onTouchStart}
      onLinkLongPress={longPress ? onLinkLongPress : undefined}
    />
  );
}

const MarkdownPart = memo(function MarkdownPart({
  text,
  compact = false,
  muted = false,
  selectable = true,
  streaming = false,
  onLinkPress,
  agentCommands: _agentCommands,
  external = false,
  messageAt,
  commandHints = null,
  ...imageContext
}: MarkdownRendererProps & { commandHints?: CommandHints | null }) {
  const environment = useAssistantFileLinkEnvironment();
  const actions = useAssistantFileLinkActions();
  const workspaceForgeShorthand = useForgeShorthand();
  const forgeShorthand = external ? null : workspaceForgeShorthand;
  const environmentMatchesHost =
    !imageContext.serverId || imageContext.serverId === environment.serverId;
  const client =
    imageContext.client ??
    (environmentMatchesHost && environment.client?.readFile
      ? { readFile: environment.client.readFile.bind(environment.client) }
      : undefined);
  const { markdown, imageSources, linkRecognition, linkSource } = useMarkdownSource(
    text,
    {
      workspaceRoot: environmentMatchesHost ? environment.workspaceRoot : undefined,
      serverId: environment.serverId,
      ...imageContext,
      client,
    },
    {
      commandNames: commandHints?.names,
      forgeReferencePattern: forgeShorthand?.pattern,
      external,
    },
  );
  const [image, setImage] = useState<ImageLightboxSource | null>(null);
  const findSavedCopy = useSavedLinkCopy();
  // What a link is, for pressing it and for its menu alike.
  const readLink = useStableEvent(({ url, sourceType }: LinkPressEvent): ReadMarkdownLink => {
    if (external) {
      // The parser still autolinks bare http, www and email text; only https links open.
      const safe = pluginOverviewUrl(url);
      return safe ? { kind: "web", url: safe } : { kind: "inert" };
    }
    const command = commandHints && matchCommandLink(url, sourceType, commandHints.names);
    if (command) return { kind: "command", command };
    const forgeUrl = sourceType === "text" ? forgeShorthand?.resolve(url) : null;
    if (forgeUrl) return { kind: "web", url: forgeUrl };
    return { kind: "source", source: linkSource(url, sourceType) };
  });
  const pressLink = useStableEvent((event: LinkPressEvent) => {
    const link = readLink(event);
    if (link.kind === "web") {
      void openExternalUrl(link.url);
    } else if (link.kind === "command") {
      commandHints?.insert(link.command);
    } else if (link.kind === "source") {
      const copy = messageAt === undefined ? null : findSavedCopy(link.source, messageAt);
      if (copy) {
        router.push(buildSavedFileRoute(copy.file));
        return;
      }
      if (onLinkPress && !actions.canResolveFile(link.source)) onLinkPress(event.url);
      else actions.open(link.source, "preferred");
    }
  });
  const describeLink = useStableEvent((pressed: LinkPressEvent): LinkMenuSubject | null => {
    const link = readLink(pressed);
    const { serverId, workspaceId, workspaceRoot } = environment;
    const workspace =
      !external && serverId && workspaceRoot ? { serverId, workspaceId, workspaceRoot } : null;
    const web = (url: string) =>
      isHttpUrl(url) ? ({ kind: "web", url, workspace } as const) : null;
    if (link.kind === "web") return web(link.url);
    if (link.kind !== "source") return null;
    const inspection = actions.inspect(link.source);
    if (inspection?.kind === "url") return web(inspection.url);
    if (!inspection || !workspace) return null;
    return { kind: "path", source: link.source, inspection, workspace };
  });
  // A link with a saved copy offers on long press to open or fetch it again; any other link
  // gets the link menu (`link-menu`). Saving a file for offline use sits in that menu.
  const { t } = useTranslation();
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
            onPress: () => router.push(buildSavedFileRoute(copy.file)),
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
  const pressImage = useStableEvent(({ url }: { url: string }) => {
    if (url !== PENDING_MARKDOWN_IMAGE) setImage({ type: "uri", uri: url });
  });
  const closeImage = useStableEvent(() => setImage(null));
  // Web offers "Add note" over the browser selection; native has only the selection menu.
  const noteMenuItems = useChatNoteContextMenuItems();
  const contextMenuItems = isWeb ? undefined : noteMenuItems;
  // Shell fences leave the library only where a Run control can work.
  const canRun = useCodeRunScope() !== null;
  const segments = useMemo<FenceSegment[]>(() => {
    if (!isWeb) return splitNativeFences(markdown, canRun ? isRunnableShellFence : null);
    // The web engine hands a code block only its first info word, so fences naming a run host
    // or folder leave it to keep `host=`/`cwd=`.
    const tagged = canRun && FENCE_RUN_OPTION.test(markdown);
    return splitNativeFences(markdown, tagged ? isRunnableTaggedShellFence : null, {
      diagrams: false,
    });
  }, [markdown, canRun]);
  return (
    <MarkdownStreamingContext.Provider value={streaming}>
      <LinkMenu describeLink={describeLink}>
        <MarkdownBlockStack imageSources={imageSources}>
          {segments.map((segment) => {
            const key = `${segment.kind}:${segment.id}`;
            if (segment.kind === "mermaid") return <MermaidFence key={key} code={segment.source} />;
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
                uniProps={pickMarkdownStyle(compact, muted)}
                flavor="github"
                selectable={selectable}
                md4cFlags={external ? EXTERNAL_MD4C_FLAGS : MD4C_FLAGS}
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
      {image ? <AttachmentLightbox source={image} onClose={closeImage} /> : null}
    </MarkdownStreamingContext.Provider>
  );
});
