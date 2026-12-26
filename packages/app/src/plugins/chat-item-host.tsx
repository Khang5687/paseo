import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginHostProps, PluginOpenScreenInput } from "@getpaseo/plugin/client";
import { useMemo, type ComponentType } from "react";
import { withUnistyles } from "react-native-unistyles";
import { pluginThemeMapping, usePluginItemHost } from "./item-host";
import { usePluginOpenScreen } from "./navigation";
import { PluginEnvironmentProvider } from "./popover";
import { SurfaceErrorBoundary } from "./surface-error-boundary";
import type { InstalledPlugin } from "./types";

interface ChatItemProps {
  agentId: string;
  workspaceId?: string;
}

interface PluginChatItemHostProps<Target extends ChatItemProps> {
  plugin: InstalledPlugin;
  /** The chat the item belongs to, handed to the component as props. Keep the object stable. */
  target: Target;
  Component: ComponentType<
    PluginHostProps & Target & { openScreen(input: PluginOpenScreenInput): void }
  >;
}

/** Draws one plugin component for one chat, behind its own error boundary and environment. */
function ChatItemHost<Target extends ChatItemProps>({
  plugin,
  target,
  Component,
  theme,
}: PluginChatItemHostProps<Target> & { theme: PluginTheme }) {
  const { environment, props: hostProps } = usePluginItemHost(plugin, theme);
  const openScreen = usePluginOpenScreen(plugin);
  const props = useMemo(
    () => ({ ...hostProps, ...target, openScreen }),
    [hostProps, openScreen, target],
  );
  return (
    <SurfaceErrorBoundary installation={plugin} resetKey={target.agentId} Surface={Component}>
      <PluginEnvironmentProvider environment={environment}>
        <Component {...props} />
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedChatItemHost = withUnistyles(ChatItemHost);

export function PluginChatItemHost<Target extends ChatItemProps>(
  props: PluginChatItemHostProps<Target>,
) {
  // `withUnistyles` drops the type parameter; the props above keep Target and Component matched.
  const Host = ThemedChatItemHost as ComponentType<
    PluginChatItemHostProps<Target> & { uniProps: typeof pluginThemeMapping }
  >;
  return <Host {...props} uniProps={pluginThemeMapping} />;
}
