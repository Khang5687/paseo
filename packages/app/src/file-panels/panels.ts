import { useMemo } from "react";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { useInstalledPlugins } from "@/plugins/registry";
import type { SavePendingChanges } from "@/panels/panel-instance-attributes";
import { canServeMedia } from "@/media-stream/address";
import { useSessionStore } from "@/stores/session-store";
import { hostFilePanels, type FilePanel } from "./catalog";
import type { OpenFileStream } from "./file/handle";
import type { MediaMoment } from "./media-player/types";
import { canShowPdf } from "./pdf/support";
import { resolveFilePanel, type FilePanelFile } from "./resolve";
export type { FilePanel, PluginFilePanel } from "./catalog";

/** Props shared by built-in file panels; excludes plugin-owned capabilities such as `openScreen`. */
export type BuiltinFilePanelProps = Omit<PluginFilePanelProps, "openScreen"> & {
  openStream: OpenFileStream;
  mediaMoment: MediaMoment;
  /** Gives the tab a way to write the panel's unsaved work before it closes. */
  onSaveReady(save: SavePendingChanges | undefined): void;
};

const DEVICE = { inlinePdf: canShowPdf };
const STREAMING_DEVICE = { ...DEVICE, streamsMedia: true };

export function useFilePanels(serverId: string): readonly FilePanel[] {
  const plugins = useInstalledPlugins();
  // COMPAT(fileRangeReads): added in v0.22.4, remove gate after 2027-06-29.
  const streamsMedia = useSessionStore(
    (state) =>
      canServeMedia && state.sessions[serverId]?.serverInfo?.features?.fileRangeReads === true,
  );
  return useMemo(
    () =>
      hostFilePanels(
        plugins.filter((plugin) => plugin.serverId === serverId),
        streamsMedia ? STREAMING_DEVICE : DEVICE,
      ),
    [plugins, serverId, streamsMedia],
  );
}

/** Every host's panels; a plugin installed on several hosts contributes its panels once per host. */
export function useAllHostsFilePanels(): readonly FilePanel[] {
  const plugins = useInstalledPlugins();
  return useMemo(() => hostFilePanels(plugins, DEVICE), [plugins]);
}

/** Whether Paseo has a panel that shows this file, by the same rule the file page uses. */
export function useHasFilePanel(serverId: string, file: FilePanelFile | null): boolean {
  const candidates = useFilePanels(serverId);
  return useMemo(
    () => file !== null && resolveFilePanel({ file, candidates, associations: {} }).panel !== null,
    [candidates, file],
  );
}
