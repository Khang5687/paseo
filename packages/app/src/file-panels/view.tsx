import { PluginClientStateProvider } from "@getpaseo/plugin/client/host";
import { createPluginClientStateSource } from "@/plugins/client-state/source";
import { useCallback, useMemo, useState } from "react";
import type { PluginFilePanelProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import { withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePaneContext } from "@/panels/pane-context";
import { usePanelTab, type SavePendingChanges } from "@/panels/panel-instance-attributes";
import { useHosts } from "@/runtime/host-runtime";
import { usePluginHostNavigation } from "@/plugins/host-navigation";
import { resolvePluginPlatform } from "@/plugins/platform";
import { toPluginTheme } from "@/plugins/theme";
import type { Theme } from "@/styles/theme";
import type { OpenFileStream } from "./file/handle";
import type { MediaMoment } from "./media-player/types";
import type { BuiltinFilePanelProps, FilePanel } from "./panels";
import type { RenderingFilePanel, SourceFilePanel } from "./catalog";
import { BuiltinFilePanelView } from "./builtin";
import { PluginFilePanelHost } from "./plugin-host";

type Props = Pick<PluginFilePanelProps, "file" | "params" | "revision"> & {
  panel: FilePanel;
  openStream: OpenFileStream;
  mediaMoment: MediaMoment;
  suspendPendingSave?: () => () => void;
};

function BuiltinFilePanelHost({
  panel,
  suspendPendingSave,
  ...props
}: Omit<BuiltinFilePanelProps, "tab" | "onSaveReady"> & {
  panel: RenderingFilePanel | SourceFilePanel;
  suspendPendingSave?: () => () => void;
}) {
  const [savePendingChanges, setSavePendingChanges] = useState<SavePendingChanges>();
  const handleSaveReady = useCallback(
    (save: SavePendingChanges | undefined) => setSavePendingChanges(() => save),
    [],
  );
  const tab = usePanelTab({ suspendPendingSave, savePendingChanges });
  return <BuiltinFilePanelView {...props} tab={tab} onSaveReady={handleSaveReady} panel={panel} />;
}

function FilePanelHost({
  panel,
  openStream,
  mediaMoment,
  suspendPendingSave,
  theme,
  ...input
}: Props & { theme: PluginTheme }) {
  const { workspace } = usePaneContext();
  const { workspaceId, serverId } = workspace;
  const compact = useIsCompactFormFactor();
  const hosts = useHosts();
  const label = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
  const host = useMemo(() => ({ id: serverId, label }), [serverId, label]);
  const layout = useMemo(() => ({ compact, platform: resolvePluginPlatform() }), [compact]);
  const stateSource = useMemo(() => createPluginClientStateSource(serverId), [serverId]);
  const navigation = usePluginHostNavigation(serverId);
  const props: Omit<BuiltinFilePanelProps, "tab" | "onSaveReady" | "openStream" | "mediaMoment"> = {
    ...input,
    workspaceId,
    theme,
    host,
    layout,
    navigation,
  };
  if (panel.builtin)
    return (
      <PluginClientStateProvider source={stateSource}>
        <BuiltinFilePanelHost
          {...props}
          panel={panel}
          openStream={openStream}
          mediaMoment={mediaMoment}
          suspendPendingSave={suspendPendingSave}
        />
      </PluginClientStateProvider>
    );
  return <PluginFilePanelHost {...props} panel={panel} suspendPendingSave={suspendPendingSave} />;
}
const ThemedHost = withUnistyles(FilePanelHost);
const themeMapping = (theme: Theme) => ({ theme: toPluginTheme(theme) });
export function FilePanelView(props: Props) {
  return <ThemedHost {...props} uniProps={themeMapping} />;
}
