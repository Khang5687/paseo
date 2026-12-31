import type { PluginFilePanelContribution, InstalledPlugin } from "@/plugins/types";
import type { FilePanelCandidate } from "./resolve";

/**
 * The most a panel reads whole over the host connection before it plays or shows it. A bigger file
 * opens with Download instead, unless the device plays it while it arrives.
 */
export const MEDIA_PREVIEW_MAX_BYTES = 100 * 1024 * 1024;

const renderingPanels = [
  {
    id: "builtin:markdown",
    builtin: true,
    files: { extensions: ["md", "markdown"] },
    fileKind: "text",
  },
  {
    id: "builtin:html",
    builtin: true,
    files: { extensions: ["html", "htm"] },
    fileKind: "text",
  },
  {
    id: "builtin:image",
    builtin: true,
    files: { extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] },
    fileKind: "image",
  },
  {
    id: "builtin:video",
    builtin: true,
    files: { extensions: ["mp4", "mov", "webm", "m4v"] },
    fileKind: "binary",
    maxBytes: MEDIA_PREVIEW_MAX_BYTES,
  },
  {
    id: "builtin:audio",
    builtin: true,
    files: { extensions: ["mp3", "m4a", "wav", "ogg", "aac", "flac"] },
    fileKind: "binary",
    maxBytes: MEDIA_PREVIEW_MAX_BYTES,
  },
  {
    id: "builtin:pdf",
    builtin: true,
    files: { extensions: ["pdf"] },
    fileKind: "binary",
    maxBytes: MEDIA_PREVIEW_MAX_BYTES,
  },
] as const satisfies readonly FilePanelCandidate[];

/**
 * Paseo's editor, the floor for text files: every text file no other built-in claims has it, so a
 * text file always opens with some panel. A built-in that claims a file owns its source view.
 */
export const sourceFilePanel = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
} as const satisfies FilePanelCandidate;

export type RenderingFilePanel = Omit<(typeof renderingPanels)[number], "maxBytes"> & {
  readonly maxBytes?: number;
};
export type SourceFilePanel = typeof sourceFilePanel;

/**
 * Every panel a host offers, in resolver order: the built-ins that render a file, then plugin
 * panels, then Source. Source is last so a plugin panel is the default over it.
 *
 * `inlinePdf` is false where the device has no PDF viewer to embed (an Android binary without the
 * app's own), so a PDF opens with Download there unless a plugin panel claims it. `streamsMedia` is
 * true where video and audio play while they arrive, so their size does not matter.
 */
export function filePanelCatalog<Plugin extends FilePanelCandidate>(
  pluginPanels: readonly Plugin[],
  device: FilePanelDevice = { inlinePdf: true },
): readonly (RenderingFilePanel | Plugin | SourceFilePanel)[] {
  const builtins: RenderingFilePanel[] = [];
  for (const panel of renderingPanels) {
    if (panel.id === "builtin:pdf" && !device.inlinePdf) continue;
    const streams = panel.id === "builtin:video" || panel.id === "builtin:audio";
    builtins.push(streams && device.streamsMedia ? { ...panel, maxBytes: undefined } : panel);
  }
  return [...builtins, ...pluginPanels, sourceFilePanel];
}

export interface FilePanelDevice {
  inlinePdf: boolean;
  streamsMedia?: boolean;
}

export interface PluginFilePanel {
  id: string;
  builtin: false;
  files: PluginFilePanelContribution["files"];
  plugin: InstalledPlugin;
  contribution: PluginFilePanelContribution;
}
export type FilePanel = RenderingFilePanel | PluginFilePanel | SourceFilePanel;

export function hostFilePanels(
  plugins: readonly InstalledPlugin[],
  device?: FilePanelDevice,
): readonly FilePanel[] {
  return filePanelCatalog<PluginFilePanel>(
    plugins.flatMap((plugin) =>
      plugin.filePanels.map((contribution) => ({
        id: `plugin:${plugin.id}/${contribution.id}`,
        builtin: false,
        files: contribution.files,
        plugin,
        contribution,
      })),
    ),
    device,
  );
}
