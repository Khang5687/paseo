import type {
  PluginChatFooterItemContribution,
  PluginChatFooterItemProps,
} from "@getpaseo/plugin/client";
import { createContext, useContext, useMemo } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PluginChatItemHost } from "../chat-item-host";
import { useInstalledPlugins } from "../registry";
import type { InstalledPlugin } from "../types";

const InsideChatFooterContext = createContext(false);

export function useInsidePluginChatFooter(): boolean {
  return useContext(InsideChatFooterContext);
}

interface ChatFooterItemTarget {
  plugin: InstalledPlugin;
  item: PluginChatFooterItemContribution;
}

/**
 * Declarative chat footer items at the bottom of an agent's scrolling transcript.
 * Each item receives a raw bounded canvas (chat column width, zero imposed host horizontal
 * padding or chrome) behind its own error boundary and plugin environment.
 */
export function PluginChatFooterItems({
  serverId,
  agentId,
  workspaceId,
}: {
  serverId: string;
  agentId: string;
  workspaceId?: string;
}) {
  const installed = useInstalledPlugins();
  const targets = useMemo<ChatFooterItemTarget[]>(
    () =>
      installed
        .filter((plugin) => plugin.serverId === serverId)
        .flatMap((plugin) => plugin.chatFooterItems.map((item) => ({ plugin, item }))),
    [installed, serverId],
  );
  const target = useMemo<Pick<PluginChatFooterItemProps, "agentId" | "workspaceId">>(
    () => ({ agentId, workspaceId }),
    [agentId, workspaceId],
  );
  if (targets.length === 0) return null;
  return (
    <InsideChatFooterContext.Provider value={true}>
      <View style={styles.container} testID="plugin-chat-footer-items">
        {targets.map(({ plugin, item }) => (
          <PluginChatItemHost
            key={`${plugin.id}/${item.id}:${agentId}`}
            plugin={plugin}
            target={target}
            Component={item.Component}
          />
        ))}
      </View>
    </InsideChatFooterContext.Provider>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    minWidth: 0,
  },
}));
