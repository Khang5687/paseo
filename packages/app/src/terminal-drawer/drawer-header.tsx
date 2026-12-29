import { useCallback, useEffect, useMemo, useRef } from "react";
import { ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import { useTranslation } from "react-i18next";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ExternalLink from "lucide-react-native/icons/external-link";
import Maximize2 from "lucide-react-native/icons/maximize-2";
import MessageSquare from "lucide-react-native/icons/message-square";
import Minimize2 from "lucide-react-native/icons/minimize-2";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { ToolbarButton, paneContentToolbarIconSize } from "@/components/ui/pane-content-toolbar";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { PressHighlight } from "@/components/ui/press-highlight";
import { drawerTabLabels, type DrawerTerminal } from "./model";

const ThemedPlus = withUnistyles(Plus);
const ThemedTrash = withUnistyles(Trash2);
const ThemedPopOut = withUnistyles(ExternalLink);
const ThemedMaximize = withUnistyles(Maximize2);
const ThemedMinimize = withUnistyles(Minimize2);
const ThemedHide = withUnistyles(ChevronDown);

/** The part of the tab before the open one that stays in view, so it shows there are more. */
const TAB_SCROLL_MARGIN = 24;

function DrawerTab({
  terminalId,
  label,
  active,
  compact,
  onSelect,
  onPlaced,
}: {
  terminalId: string;
  label: string;
  active: boolean;
  compact: boolean;
  onSelect: (terminalId: string) => void;
  onPlaced: (terminalId: string, x: number) => void;
}) {
  const handlePress = useCallback(() => onSelect(terminalId), [onSelect, terminalId]);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => onPlaced(terminalId, event.nativeEvent.layout.x),
    [onPlaced, terminalId],
  );
  return (
    <PressHighlight
      accessibilityRole="tab"
      accessibilityState={active ? SELECTED : UNSELECTED}
      onPress={handlePress}
      onLayout={handleLayout}
      style={[styles.tab, compact && styles.tabCompact, active && styles.tabActive]}
      highlightStyle={styles.tabPressed}
      testID={`terminal-drawer-tab-${terminalId}`}
    >
      <Text numberOfLines={1} style={[styles.tabLabel, active && styles.tabLabelActive]}>
        {label}
      </Text>
    </PressHighlight>
  );
}

const SELECTED = { selected: true };
const UNSELECTED = { selected: false };

export interface DrawerHeaderProps {
  terminals: DrawerTerminal[];
  activeTerminalId: string | null;
  compact: boolean;
  isCreating: boolean;
  maximized: boolean;
  onSelect: (terminalId: string) => void;
  onAdd: () => void;
  onCloseActive: () => void;
  onPopOutActive: () => void;
  onToggleMaximized: () => void;
  onHide: () => void;
  /** Phone full screen only: jump to the chat, leaving the terminal one tap away. */
  onShowChat?: () => void;
}

/** Tabs for the chat's terminals and the drawer's actions, in one row. */
export function DrawerHeader({
  terminals,
  activeTerminalId,
  compact,
  isCreating,
  maximized,
  onSelect,
  onAdd,
  onCloseActive,
  onPopOutActive,
  onToggleMaximized,
  onHide,
  onShowChat,
}: DrawerHeaderProps) {
  const { t } = useTranslation();
  const iconSize = paneContentToolbarIconSize(compact);
  const hasActive = activeTerminalId !== null;
  const labels = useMemo(
    () => drawerTabLabels(terminals, (index) => t("terminalDrawer.tabTitle", { index: index + 1 })),
    [t, terminals],
  );
  const scrollRef = useRef<ScrollView>(null);
  const places = useRef(new Map<string, number>());
  const scrollToTab = useCallback((terminalId: string) => {
    const x = places.current.get(terminalId);
    if (x === undefined) return;
    scrollRef.current?.scrollTo({ x: Math.max(0, x - TAB_SCROLL_MARGIN), animated: true });
  }, []);
  // A new terminal is picked before its tab has a place, so its first layout scrolls to it.
  const handlePlaced = useCallback(
    (terminalId: string, x: number) => {
      const isNew = !places.current.has(terminalId);
      places.current.set(terminalId, x);
      if (isNew && terminalId === activeTerminalId) scrollToTab(terminalId);
    },
    [activeTerminalId, scrollToTab],
  );
  useEffect(() => {
    if (activeTerminalId) scrollToTab(activeTerminalId);
  }, [activeTerminalId, scrollToTab]);
  return (
    <View style={styles.header}>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabs}
        contentContainerStyle={styles.tabsContent}
      >
        {terminals.map((terminal, index) => (
          <DrawerTab
            key={terminal.id}
            terminalId={terminal.id}
            label={labels[index]}
            active={terminal.id === activeTerminalId}
            compact={compact}
            onSelect={onSelect}
            onPlaced={handlePlaced}
          />
        ))}
      </ScrollView>
      <View style={styles.actions}>
        <ToolbarButton
          label={t("terminalDrawer.newTerminal")}
          onPress={onAdd}
          disabled={isCreating}
          compact={compact}
          testID="terminal-drawer-new"
        >
          <ThemedPlus size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        {onShowChat ? (
          <Button
            variant="outline"
            size="sm"
            leftIcon={MessageSquare}
            onPress={onShowChat}
            testID="terminal-drawer-show-chat"
          >
            {t("terminalDrawer.backToChat")}
          </Button>
        ) : null}
        {compact ? null : (
          <ToolbarButton
            label={maximized ? t("terminalDrawer.restore") : t("terminalDrawer.maximize")}
            onPress={onToggleMaximized}
            selected={maximized}
            testID="terminal-drawer-maximize"
          >
            {maximized ? (
              <ThemedMinimize size={iconSize} uniProps={mutedIconColorMapping} />
            ) : (
              <ThemedMaximize size={iconSize} uniProps={mutedIconColorMapping} />
            )}
          </ToolbarButton>
        )}
        <ToolbarButton
          label={t("terminalDrawer.popOut")}
          onPress={onPopOutActive}
          disabled={!hasActive}
          compact={compact}
          testID="terminal-drawer-pop-out"
        >
          <ThemedPopOut size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        <ToolbarButton
          label={t("terminalDrawer.closeTerminal")}
          onPress={onCloseActive}
          disabled={!hasActive}
          compact={compact}
          testID="terminal-drawer-kill"
        >
          <ThemedTrash size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
        <ToolbarButton
          label={t("terminalDrawer.hide")}
          onPress={onHide}
          compact={compact}
          testID="terminal-drawer-hide"
        >
          <ThemedHide size={iconSize} uniProps={mutedIconColorMapping} />
        </ToolbarButton>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[1],
    gap: theme.spacing[1],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  tabs: {
    flex: 1,
    minWidth: 0,
  },
  tabsContent: {
    alignItems: "center",
    gap: theme.spacing[1],
  },
  tab: {
    maxWidth: 180,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  tabCompact: {
    maxWidth: 140,
  },
  tabActive: {
    backgroundColor: theme.colors.surface2,
  },
  tabPressed: {
    backgroundColor: theme.colors.surface1,
  },
  tabLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  tabLabelActive: {
    color: theme.colors.foreground,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
}));
