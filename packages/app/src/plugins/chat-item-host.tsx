import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginOpenScreenInput, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useCallback, type ComponentType, type ReactElement } from "react";
import { withUnistyles } from "react-native-unistyles";
import { usePluginHostNavigation } from "./host-navigation";
import { pluginThemeMapping, usePluginItemHost } from "./item-host";
import { usePluginOpenScreen } from "./navigation";
import { PluginEnvironmentProvider } from "./popover";
import { SurfaceErrorBoundary } from "./surface-error-boundary";
import type { InstalledPlugin } from "./types";

interface ChatItemProps {
  agentId: string;
  workspaceId?: string;
}

type ChatItemHostProps = PluginSurfaceProps & { openScreen(input: PluginOpenScreenInput): void };

interface PluginChatItemHostProps<Target extends ChatItemProps> {
  plugin: InstalledPlugin;
  /** The chat the item belongs to, handed to the component as props. Keep the object stable. */
  target: Target;
  Component: ComponentType<ChatItemHostProps & Target>;
  /** Told the error when the component throws, in place of drawing it. Keep the function stable. */
  onFailed?(error: unknown): void;
}

/** Draws one plugin component for one chat, behind its own error boundary and environment. */
export function PluginChatItemHost<Target extends ChatItemProps>({
  plugin,
  target,
  Component,
  onFailed,
}: PluginChatItemHostProps<Target>) {
  // `withUnistyles` drops type parameters, so Target stays on this side of it.
  const renderItem = useCallback(
    (hostProps: ChatItemHostProps) => (
      <SurfaceErrorBoundary
        installation={plugin}
        resetKey={target.agentId}
        Surface={Component}
        onFailed={onFailed}
      >
        <Component {...hostProps} {...target} />
      </SurfaceErrorBoundary>
    ),
    [Component, onFailed, plugin, target],
  );
  return (
    <ThemedChatItemHost plugin={plugin} renderItem={renderItem} uniProps={pluginThemeMapping} />
  );
}

function ChatItemHost({
  plugin,
  renderItem,
  theme,
}: {
  plugin: InstalledPlugin;
  renderItem: (props: ChatItemHostProps) => ReactElement;
  theme: PluginTheme;
}) {
  const { environment, props } = usePluginItemHost(plugin, theme);
  const openScreen = usePluginOpenScreen(plugin);
  const navigation = usePluginHostNavigation(plugin.serverId);
  return (
    <PluginEnvironmentProvider environment={environment}>
      {renderItem({ ...props, openScreen, navigation })}
    </PluginEnvironmentProvider>
  );
}

const ThemedChatItemHost = withUnistyles(ChatItemHost);
