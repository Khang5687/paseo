import { useWorkspace } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  AssistantFileLinkResolverProvider,
  useAssistantFileLinkActions,
  useAssistantFileLinkEnvironment,
} from "@/assistant-file-links";
import { resolveMarkdownFileDirectory } from "@/components/markdown/image-source";
import { isWeb } from "@/constants/platform";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import type { TextFileEditorProps } from "../source/panel";
import { FilePanelLoading } from "../loading";
import { liveMarkdownAppearance } from "./appearance";
import type { LiveMarkdownLabels, LiveMarkdownLanguage, LiveMarkdownLayout } from "./controller";
import { createMarkdownEditorImageLoader } from "./images";
import { LiveMarkdownView } from "./view";

export { LIVE_MARKDOWN_EDITOR_SUPPORTED } from "./view";

const ThemedLiveMarkdownView = withUnistyles(LiveMarkdownView, (theme: Theme) => ({
  appearance: liveMarkdownAppearance(theme),
}));

/** The app's language as one the editor's own words ship in; the rest get English. */
const EDITOR_LANGUAGES: Record<string, LiveMarkdownLanguage> = {
  en: "en",
  zh: "zh",
  ja: "ja",
  ko: "ko",
};

/**
 * The Markdown panel's Preview while the file is editable: the drawn document, edited in place.
 * Links and images resolve against the file's folder, as in the read-only preview.
 */
export function MarkdownLiveEditor(props: TextFileEditorProps) {
  const workspaceRoot = useWorkspace(props.workspaceId, (workspace) => workspace.directory) ?? "";
  const environment = useAssistantFileLinkEnvironment();
  const folder = resolveMarkdownFileDirectory({ markdownPath: props.params.path, workspaceRoot });
  return (
    <AssistantFileLinkResolverProvider {...environment} relativePathBase={folder ?? undefined}>
      <LinkedMarkdownLiveEditor {...props} workspaceRoot={workspaceRoot} folder={folder} />
    </AssistantFileLinkResolverProvider>
  );
}

function LinkedMarkdownLiveEditor({
  model,
  params,
  host,
  active,
  workspaceRoot,
  folder,
}: TextFileEditorProps & { workspaceRoot: string; folder: string | null }) {
  const { t, i18n } = useTranslation();
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const actions = useAssistantFileLinkActions();
  const compact = useIsCompactFormFactor();
  const touch = useRevealsWithoutHover();
  // Web mounts the editor in the same commit; only the native page takes a moment to start.
  const [ready, setReady] = useState(isWeb);

  const fileName = params.path.replace(/\\/g, "/").split("/").pop() ?? params.path;
  const docPath = folder ? `${folder.replace(/\/$/, "")}/${fileName}` : null;
  const language = EDITOR_LANGUAGES[i18n.language.split("-")[0]] ?? "en";

  const labels = useMemo<LiveMarkdownLabels>(
    () => ({
      addRow: t("panels.file.editor.live.addRow"),
      addColumn: t("panels.file.editor.live.addColumn"),
      newColumn: t("panels.file.editor.live.newColumn"),
      checkbox: t("panels.file.editor.live.checkbox"),
      openLink: t("panels.file.editor.live.openLink"),
      slash: {
        heading: t("panels.file.editor.live.slash.heading"),
        list: t("panels.file.editor.live.slash.list"),
        checkbox: t("panels.file.editor.live.slash.checkbox"),
        table: t("panels.file.editor.live.slash.table"),
        code: t("panels.file.editor.live.slash.code"),
        link: t("panels.file.editor.live.slash.link"),
        quote: t("panels.file.editor.live.slash.quote"),
      },
      bar: {
        bold: t("panels.file.editor.live.bar.bold"),
        italic: t("panels.file.editor.live.bar.italic"),
        list: t("panels.file.editor.live.bar.list"),
        checkbox: t("panels.file.editor.live.bar.checkbox"),
        slash: t("panels.file.editor.live.bar.slash"),
        undo: t("panels.file.editor.live.bar.undo"),
        hide: t("panels.file.editor.live.bar.hide"),
      },
    }),
    [t],
  );
  const layout = useMemo<LiveMarkdownLayout>(
    () => ({ compact, keyboardBar: touch, linkButton: touch }),
    [compact, touch],
  );

  const images = useMemo(
    () =>
      createMarkdownEditorImageLoader({
        filePath: params.path,
        workspaceRoot,
        client,
        serverId: host.id,
        output: isWeb ? "page-url" : "data-url",
      }),
    [client, host.id, params.path, workspaceRoot],
  );
  useEffect(() => () => images.dispose(), [images]);

  const loadImage = useCallback((src: string) => images.load(src), [images]);
  const openFile = useCallback(
    (path: string) => actions.open({ href: path }, "preferred"),
    [actions],
  );
  const openExternal = useCallback(
    (url: string) => actions.open({ href: url }, "preferred"),
    [actions],
  );
  const handleReady = useCallback(() => setReady(true), []);

  return (
    <View style={styles.container}>
      <ThemedLiveMarkdownView
        model={model}
        docPath={docPath}
        active={active}
        layout={layout}
        labels={labels}
        language={language}
        loadImage={loadImage}
        onOpenFile={openFile}
        onOpenExternal={openExternal}
        onReady={handleReady}
      />
      {ready ? null : <FilePanelLoading />}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, minHeight: 0 },
});
