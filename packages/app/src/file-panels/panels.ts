import { useMemo } from "react";
import { Platform } from "react-native";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import { useInstalledPlugins } from "@/plugins/registry";
import type { SavePendingChanges } from "@/panels/panel-instance-attributes";
import { hostFilePanels, type FilePanel } from "./catalog";
import { resolveFilePanel, type FilePanelFile } from "./resolve";
export type { FilePanel, PluginFilePanel } from "./catalog";

/** Props shared by built-in file panels; excludes plugin-owned capabilities such as `openScreen`. */
export type BuiltinFilePanelProps = Omit<PluginFilePanelProps, "openScreen"> & {
  /** Gives the tab a way to write the panel's unsaved work before it closes. */
  onSaveReady(save: SavePendingChanges | undefined): void;
};

// Android's WebView has no PDF viewer; DocumentFrame refuses PDFs there.
const DEVICE = { inlinePdf: Platform.OS !== "android" };

export function useFilePanels(serverId: string): readonly FilePanel[] {
  const plugins = useInstalledPlugins();
  return useMemo(
    () =>
      hostFilePanels(
        plugins.filter((plugin) => plugin.serverId === serverId),
        DEVICE,
      ),
    [plugins, serverId],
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
