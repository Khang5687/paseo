import { useWorkspace, useFileUrl } from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "./panels";
import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { FileHtmlPreview } from "./html-preview";
import { FilePanelLoading } from "./loading";
import { LIVE_MARKDOWN_EDITOR_SUPPORTED, MarkdownLiveEditor } from "./markdown-editor";
import { FileMarkdownPreview } from "./markdown-preview";
import { MediaPlayer } from "./media-player";
import { QualityBar } from "./media-player/quality-bar";
import { useMediaUrl } from "./media-player/use-media-url";
import { PdfPages } from "./pdf";
import { TextFilePanel, type TextFilePreviewProps } from "./source/panel";
import type { RenderingFilePanel, SourceFilePanel } from "./catalog";

/** Source: the text file panel with no Preview, for text files no other built-in panel claims. */
function SourcePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} />;
}

/**
 * Markdown: the text file panel with the rendered document as its Preview, edited in place where
 * the live editor runs. A file too large to edit keeps the read-only Preview.
 */
function MarkdownPanel(props: BuiltinFilePanelProps) {
  return (
    <TextFilePanel
      {...props}
      preview={MarkdownPreview}
      editor={LIVE_MARKDOWN_EDITOR_SUPPORTED ? MarkdownLiveEditor : undefined}
    />
  );
}

/** HTML: the text file panel with the sandboxed page as its Preview. */
function HtmlPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={HtmlPreview} />;
}

/** Shows Loading until the rendered Markdown has laid out once; later edits keep the content. */
function MarkdownPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const workspaceRoot = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const [rendered, setRendered] = useState(false);
  const handleLayout = useCallback(() => setRendered(true), []);
  return (
    <View style={styles.container}>
      <ScrollView style={styles.container} showsVerticalScrollIndicator>
        <View onLayout={handleLayout}>
          <FileMarkdownPreview
            source={text}
            filePath={params.path}
            workspaceRoot={workspaceRoot ?? ""}
            client={client}
            serverId={host.id}
          />
        </View>
      </ScrollView>
      {rendered ? null : <FilePanelLoading />}
    </View>
  );
}

/** The page owns its scrolling, so there is no ScrollView around it. */
function HtmlPreview({ text }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <FileHtmlPreview html={text} testID="file-html-preview" />
    </View>
  );
}

function ImagePanel({ file }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return <ZoomableImage uri={url.url} testID="image-file-preview" />;
}

function VideoPanel(props: BuiltinFilePanelProps) {
  return <MediaPanel {...props} kind="video" />;
}

function AudioPanel(props: BuiltinFilePanelProps) {
  return <MediaPanel {...props} kind="audio" />;
}

/** Plays the file with the device's player, while it is still on its way where that works. */
function MediaPanel({
  file,
  media: source,
  mediaMoment,
  host,
  kind,
}: BuiltinFilePanelProps & { kind: "video" | "audio" }) {
  const { t } = useTranslation();
  const connected = useHostRuntimeIsConnected(host.id);
  const { media, reportUnplayable, quality, chooseQuality } = useMediaUrl({
    file,
    source,
    moment: mediaMoment,
    connected,
  });
  if (media.status === "loading") return <FilePanelLoading />;
  if (media.status === "error") return <FilePanelError message={media.error.message} />;
  if (media.status === "unplayable") {
    return <FilePanelError message={t("panels.file.failedToLoadPreview")} />;
  }
  return (
    <View style={styles.container}>
      {quality ? <QualityBar quality={quality} onChoose={chooseQuality} /> : null}
      <MediaPlayer
        url={media.url}
        pieces={media.pieces}
        kind={kind}
        moment={mediaMoment}
        testID={`${kind}-file-preview`}
        onError={reportUnplayable}
      />
    </View>
  );
}

function PdfPanel({ file }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return (
    <View style={styles.container}>
      <PdfPages url={url.url} fileName={file.name} />
    </View>
  );
}

function FilePanelError({ message }: { message: string }) {
  return (
    <View style={styles.centerState}>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

const components = {
  "builtin:markdown": MarkdownPanel,
  "builtin:html": HtmlPanel,
  "builtin:image": ImagePanel,
  "builtin:video": VideoPanel,
  "builtin:audio": AudioPanel,
  "builtin:pdf": PdfPanel,
  "builtin:source": SourcePanel,
};

export function BuiltinFilePanelView({
  panel,
  ...props
}: BuiltinFilePanelProps & { panel: RenderingFilePanel | SourceFilePanel }) {
  const Component = components[panel.id];
  return <Component {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
