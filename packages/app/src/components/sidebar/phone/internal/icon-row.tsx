import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarHeaderRow,
  SidebarIconRowContext,
  SidebarRowLongPressContext,
} from "@/components/sidebar/sidebar-header-row";
import { lucideIcon } from "@/components/ui/icon";
import { ScrollView } from "@/components/ui/scroll-view";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { builtinSidebarNavIcon, builtinSidebarNavLabelKey } from "@/sidebar-nav";
import type { PluginSidebarNavItem } from "@/sidebar-nav";
import { useOpenSidebarUsage } from "@/usage";
import { openSidebarNavButtonsSheetFromLongPress } from "@/components/sidebar/nav-buttons-sheet";

/**
 * Fork: the phone's icon row. Usage (when it is on in the sidebar) and the plugin header items, one
 * round icon button each, on one line under the Paseo mark. A plugin's badge sits on its button's
 * corner. When the buttons do not fit, the row scrolls sideways; its scroll view keeps that drag
 * from closing the sidebar (docs/mobile-panels.md). A long press on a button opens "Buttons to
 * show".
 */
export function PhoneIconRow({
  items,
  showUsage,
  onBeforeNavigate,
}: {
  items: readonly PluginSidebarNavItem[];
  showUsage: boolean;
  onBeforeNavigate: () => void;
}) {
  const rowRef = useRef<View | null>(null);
  return (
    <View ref={rowRef} collapsable={false} style={styles.row} testID="sidebar-phone-icon-row">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.content}
        testID="sidebar-phone-icon-scroll"
      >
        <SidebarIconRowContext.Provider value>
          <SidebarRowLongPressContext.Provider value={openSidebarNavButtonsSheetFromLongPress}>
            {showUsage ? <UsageIconButton /> : null}
            {items.map((item) => (
              <PluginSidebarItem
                key={item.key}
                group={item.group}
                section="header"
                fallbackAnchorRef={rowRef}
                onBeforeNavigate={onBeforeNavigate}
              />
            ))}
          </SidebarRowLongPressContext.Provider>
        </SidebarIconRowContext.Provider>
      </ScrollView>
    </View>
  );
}

/**
 * Usage opens its modal over the sidebar, as the strip it replaces did. It keeps the strip's test
 * ID: it is the same sidebar item, drawn as an icon.
 */
function UsageIconButton() {
  const { t } = useTranslation();
  const openUsage = useOpenSidebarUsage();
  return (
    <SidebarHeaderRow
      icon={lucideIcon(builtinSidebarNavIcon("usage"))}
      label={t(builtinSidebarNavLabelKey("usage"))}
      onPress={openUsage}
      testID="sidebar-usage"
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexShrink: 0,
  },
  // A 20pt glyph centred in a 44pt touch frame leaves 12pt on each side, so a 4pt inset puts the
  // first glyph on the 16pt rail with the Paseo mark. Badges sit inside their buttons' frames
  // (SidebarBadge `glyph`), so nothing reaches the scroll view's clipping edge.
  content: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[1],
    paddingBottom: theme.spacing[1],
  },
}));
