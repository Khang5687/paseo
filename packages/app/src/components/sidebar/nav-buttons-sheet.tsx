import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { create } from "zustand";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { swallowTouchRelease } from "@/components/sidebar/swallow-touch-release";
import { CheckboxRow } from "@/components/ui/checkbox";
import { createCardRowGeometry } from "@/components/ui/control-geometry";
import { DensityIcon } from "@/components/ui/density-icon";
import type { SidebarNavItem, SidebarPlace } from "@/sidebar-nav";
import { sidebarNavItemIcon, sidebarNavItemLabel } from "@/sidebar-nav/item-presentation";
import { settingsStyles } from "@/styles/settings";

interface SidebarNavButtonsSheetState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

const useSidebarNavButtonsSheetStore = create<SidebarNavButtonsSheetState>()((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

/** Opens "Buttons to show": the phone's More sheet row, or Choose shortcuts on a wide screen. */
export function openSidebarNavButtonsSheet(): void {
  useSidebarNavButtonsSheetStore.getState().setOpen(true);
}

/**
 * Opens "Buttons to show" from a long press on a Plugins row. On web the long press ends with a
 * click; swallowing it keeps that click off the sheet's rows. A tap must not arm this: its click
 * has already fired, so the swallow would eat the next tap instead.
 */
export function openSidebarNavButtonsSheetFromLongPress(): void {
  swallowTouchRelease();
  openSidebarNavButtonsSheet();
}

/**
 * Fork: the "Buttons to show" sheet. It lists the places the owner passes in, each item with a
 * checkbox, so shortcuts can be hidden without Settings: the phone's Plugins group and More sheet,
 * or the wide sidebar's shortcuts. One sidebar layout is mounted at a time, so one store serves
 * both. A phone sheet renders outside the app's providers, so the owner passes the places and the
 * command in.
 */
export function SidebarNavButtonsSheet({
  places,
  setVisible,
}: {
  places: readonly SidebarPlace[];
  setVisible: (place: SidebarPlace, item: SidebarNavItem, visible: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const visible = useSidebarNavButtonsSheetStore((state) => state.open);
  const setOpen = useSidebarNavButtonsSheetStore((state) => state.setOpen);
  const handleClose = useCallback(() => setOpen(false), [setOpen]);
  const header = useMemo(() => ({ title: t("sidebar.navButtons.title") }), [t]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={handleClose}
      testID="sidebar-nav-buttons-sheet"
    >
      <View style={styles.body}>
        {places.map((place) =>
          place.entries.length === 0 ? null : (
            <View key={place.id} style={styles.place}>
              <Text style={styles.placeTitle}>{t(place.title)}</Text>
              <View style={settingsStyles.card}>
                {place.entries.map((entry, index) => (
                  <ButtonsSheetRow
                    key={entry.item.key}
                    place={place}
                    item={entry.item}
                    withBorder={index > 0}
                    setVisible={setVisible}
                  />
                ))}
              </View>
            </View>
          ),
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

function ButtonsSheetRow({
  place,
  item,
  withBorder,
  setVisible,
}: {
  place: SidebarPlace;
  item: SidebarNavItem;
  withBorder: boolean;
  setVisible: (place: SidebarPlace, item: SidebarNavItem, visible: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const label = sidebarNavItemLabel(t, item);
  const handleToggle = useCallback(
    () => setVisible(place, item, !item.visible),
    [item, place, setVisible],
  );
  const rowStyle = useMemo(
    () => [styles.row, withBorder ? settingsStyles.rowBorder : null],
    [withBorder],
  );
  return (
    <CheckboxRow
      checked={item.visible}
      onToggle={handleToggle}
      accessibilityLabel={label}
      style={rowStyle}
      testID={`sidebar-nav-buttons-item-${item.key}`}
    >
      <DensityIcon icon={sidebarNavItemIcon(item)} size="sm" color="foregroundMuted" />
      <Text style={styles.rowLabel} numberOfLines={1}>
        {label}
      </Text>
    </CheckboxRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  place: {
    gap: theme.spacing[2],
  },
  placeTitle: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  row: {
    ...createCardRowGeometry(theme),
    justifyContent: "flex-start",
    gap: theme.spacing[3],
  },
  rowLabel: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 1,
  },
}));
