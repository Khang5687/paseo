import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { bySizing, TOUCH_TARGET } from "@/components/ui/control-geometry";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { PressHighlight } from "@/components/ui/press-highlight";
import { ICON_SIZE } from "@/styles/theme";
import { PluginIconView } from "../icons";
import { pluginThemeMapping, usePluginItemHost } from "../item-host";
import { openPluginScreen } from "../navigation";
import { PluginEnvironmentProvider } from "../popover";
import { useInstalledPlugins } from "../registry";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin, PluginNeedsYouLinkContribution } from "../types";

interface NeedsYouLinkTarget {
  /** `<pluginId>/<linkId>`, and the host as well for an `everyHost` link. */
  key: string;
  plugin: InstalledPlugin;
  link: PluginNeedsYouLinkContribution;
  /** Another host has the same row, so this one says whose it is. */
  isOneOfMany: boolean;
}

/** One row per link, on the first host's copy; an `everyHost` link has one on each host. */
function needsYouLinkTargets(installed: readonly InstalledPlugin[]): NeedsYouLinkTarget[] {
  const byLink = new Map<string, Omit<NeedsYouLinkTarget, "isOneOfMany">[]>();
  for (const plugin of installed) {
    for (const link of plugin.needsYouLinks ?? []) {
      if (!plugin.surfaces.some((surface) => surface.id === link.screenId)) continue;
      const linkKey = `${plugin.id}/${link.id}`;
      const targets = byLink.get(linkKey);
      if (!targets) byLink.set(linkKey, [{ key: `${linkKey}@${plugin.serverId}`, plugin, link }]);
      else if (link.everyHost) targets.push({ key: `${linkKey}@${plugin.serverId}`, plugin, link });
    }
  }
  return [...byLink.values()].flatMap((targets) =>
    targets.map(({ key, plugin, link }) => ({
      key,
      plugin,
      link,
      isOneOfMany: targets.length > 1,
    })),
  );
}

/** Rows at the top of Needs you that open a plugin's screen. They wait on nobody and never count. */
export function PluginNeedsYouLinks() {
  const installed = useInstalledPlugins();
  const targets = useMemo(() => needsYouLinkTargets(installed), [installed]);
  if (targets.length === 0) return null;
  return (
    <View style={styles.list} testID="needs-you-links">
      {targets.map((target) => (
        <ThemedLinkHost key={target.key} target={target} uniProps={pluginThemeMapping} />
      ))}
    </View>
  );
}

function LinkHost({ target, theme }: { target: NeedsYouLinkTarget; theme: PluginTheme }) {
  const { plugin, link } = target;
  const { useNote } = link;
  const { environment, props } = usePluginItemHost(plugin, theme);
  // A note that throws takes only itself away: the row still opens the screen.
  const renderBare = useCallback(
    () => <LinkRow target={target} hostLabel={props.host.label} note={null} />,
    [props.host.label, target],
  );
  if (!useNote) return renderBare();
  return (
    <SurfaceErrorBoundary installation={plugin} Surface={useNote} renderError={renderBare}>
      <PluginEnvironmentProvider environment={environment}>
        <NotedLinkRow target={target} hostProps={props} useNote={useNote} />
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedLinkHost = withUnistyles(LinkHost);

function NotedLinkRow({
  target,
  hostProps,
  useNote,
}: {
  target: NeedsYouLinkTarget;
  hostProps: PluginHostProps;
  useNote: NonNullable<PluginNeedsYouLinkContribution["useNote"]>;
}) {
  const note: unknown = useNote(hostProps);
  return (
    <LinkRow
      target={target}
      hostLabel={hostProps.host.label}
      note={typeof note === "string" && note.trim() ? note.trim() : null}
    />
  );
}

function LinkRow({
  target: { plugin, link, isOneOfMany },
  hostLabel,
  note,
}: {
  target: NeedsYouLinkTarget;
  hostLabel: string;
  note: string | null;
}) {
  const open = useCallback(
    () => openPluginScreen({ plugin, screen: { screenId: link.screenId } }),
    [link.screenId, plugin],
  );
  return (
    <PressHighlight
      accessibilityRole="button"
      onPress={open}
      style={styles.row}
      highlightStyle={styles.rowPressed}
      testID={`needs-you-link-${plugin.id}-${link.id}-${plugin.serverId}`}
    >
      <View style={styles.icon}>
        <ThemedIcon icon={link.icon} size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
      </View>
      <Text style={styles.title} numberOfLines={1}>
        {plugin.i18n.resolve(link.title, plugin.locale)}
        {note ? <Text style={styles.note}>{` · ${note}`}</Text> : null}
      </Text>
      {isOneOfMany ? (
        <Text style={styles.host} numberOfLines={1}>
          {hostLabel}
        </Text>
      ) : null}
      <ThemedChevron size={ICON_SIZE.md} uniProps={mutedIconColorMapping} />
    </PressHighlight>
  );
}

const ThemedIcon = withUnistyles(PluginIconView);
const ThemedChevron = withUnistyles(ChevronRight);

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: theme.spacing[1],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 32 }),
    paddingHorizontal: theme.spacing[2],
    marginHorizontal: -theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  rowPressed: {
    backgroundColor: theme.colors.surface2,
  },
  // Lucide icons draw nothing until their catalog has loaded; the title must not move then.
  icon: {
    width: ICON_SIZE.md,
    height: ICON_SIZE.md,
  },
  title: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  note: {
    color: theme.colors.foregroundMuted,
  },
  host: {
    flexShrink: 0,
    maxWidth: "40%",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
