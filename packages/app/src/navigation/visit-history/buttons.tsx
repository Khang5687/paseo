import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import { useCallback, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { WINDOW_NO_DRAG_DATASET } from "@/components/desktop/titlebar-drag-region";
import { HeaderToggleButton } from "@/components/headers/header-toggle-button";
import { swallowTouchRelease } from "@/components/sidebar/swallow-touch-release";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  iconButtonChromeGlyphSize,
  mutedIconColorMapping,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import { usePointerCapabilities } from "@/hooks/pointer-capabilities";
import { useSessionStore } from "@/stores/session-store";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { backIndex, backList, forwardIndex, moveTo, type Visits } from "./model";
import { describePlace, isPlaceOpen, openPlace } from "./places";
import { useVisitStore } from "./store";

const ThemedArrowLeft = withUnistyles(ArrowLeft);
const ThemedArrowRight = withUnistyles(ArrowRight);
const NO_KEYS: ShortcutKey[] = [];

type FindIndex = typeof backIndex;

function goTo(index: number): void {
  const place = useVisitStore.getState().places[index];
  if (!place) return;
  useVisitStore.setState((visits) => moveTo(visits, index));
  openPlace(place);
}

function useCanGo(find: FindIndex): boolean {
  const visits: Visits = useVisitStore();
  return useSessionStore((state) => find(visits, (place) => isPlaceOpen(state, place)) !== null);
}

/** Reads the target at the press, so two quick presses go two places back. */
function go(find: FindIndex): void {
  const sessions = useSessionStore.getState();
  const index = find(useVisitStore.getState(), (place) => isPlaceOpen(sessions, place));
  if (index !== null) goTo(index);
}

const goBack = () => go(backIndex);
const goForward = () => go(forwardIndex);

/** One row of the list. It names the place once, when the list opens. */
function VisitRow({ index }: { index: number }): ReactElement | null {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => goTo(index), [index]);
  const [place] = useState(() => useVisitStore.getState().places[index]);
  if (!place) return null;
  const testID = `visit-history-item-${place.kind}`;
  if (place.kind === "board") {
    return (
      <ContextMenuItem onSelect={handleSelect} testID={testID}>
        {t("board.title")}
      </ContextMenuItem>
    );
  }
  const { title, project } = describePlace(useSessionStore.getState(), place);
  const description = place.kind === "project" ? t("projectPage.titleMissing") : project;
  return (
    <ContextMenuItem onSelect={handleSelect} description={description ?? undefined} testID={testID}>
      {title}
    </ContextMenuItem>
  );
}

/** Mounts with the open list, so the places are read then and the rows hold still. */
function VisitRows(): ReactElement {
  const [indexes] = useState(() => {
    const sessions = useSessionStore.getState();
    return backList(useVisitStore.getState(), (place) => isPlaceOpen(sessions, place));
  });
  return (
    <>
      {indexes.map((index) => (
        <VisitRow key={index} index={index} />
      ))}
    </>
  );
}

function BackButton({ onBack }: { onBack: (() => void) | null }): ReactElement {
  const { t } = useTranslation();
  const canGo = useCanGo(backIndex);
  const disabled = !canGo && onBack === null;
  const { finePointer } = usePointerCapabilities();
  const [listOpen, setListOpen] = useState(false);
  const style = useIconButtonChromeStyle({ size: "large", disabled });
  // The finger lifts over the open list; its release must not click the list shut.
  const openListFromLongPress = useCallback(() => {
    swallowTouchRelease();
    setListOpen(true);
  }, []);

  return (
    <ContextMenu open={listOpen} onOpenChange={setListOpen}>
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
        <TooltipTrigger asChild triggerRefProp="triggerRef" disabled={disabled}>
          <ContextMenuTrigger
            accessible
            accessibilityRole="button"
            accessibilityLabel={t("common.actions.back")}
            dataSet={WINDOW_NO_DRAG_DATASET}
            onContextMenu={swallowTouchRelease}
            // A mouse opens the list with a right click; a held click stays a click.
            onLongPress={finePointer ? undefined : openListFromLongPress}
            onPress={onBack ?? goBack}
            style={style}
            testID="visit-history-back"
          >
            <ThemedArrowLeft
              size={iconButtonChromeGlyphSize("large")}
              uniProps={mutedIconColorMapping}
            />
          </ContextMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="center" offset={8}>
          <Text style={styles.tooltipText}>{t("common.actions.back")}</Text>
        </TooltipContent>
      </Tooltip>
      <ContextMenuContent align="start" width={300} testID="visit-history-list">
        <VisitRows />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ForwardButton(): ReactElement {
  const { t } = useTranslation();
  const label = t("workspace.browser.controls.forward");
  return (
    <HeaderToggleButton
      accessible
      accessibilityRole="button"
      accessibilityLabel={label}
      dataSet={WINDOW_NO_DRAG_DATASET}
      disabled={!useCanGo(forwardIndex)}
      onPress={goForward}
      testID="visit-history-forward"
      tooltipKeys={NO_KEYS}
      tooltipLabel={label}
      tooltipSide="bottom"
    >
      <ThemedArrowRight
        size={iconButtonChromeGlyphSize("large")}
        uniProps={mutedIconColorMapping}
      />
    </HeaderToggleButton>
  );
}

/**
 * Back and Forward through the chats, project pages and Board you opened. Wide headers only.
 * `onBack` takes the next press of Back; holding it still lists the places.
 */
export function VisitHistoryButtons({
  onBack = null,
}: {
  onBack?: (() => void) | null;
}): ReactElement | null {
  const isCompact = useIsCompactFormFactor();
  if (isCompact) return null;
  return (
    <View style={styles.row}>
      <BackButton onBack={onBack} />
      <ForwardButton />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Pulled left like the sidebar toggle, so the arrows sit on the header's content rail.
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    marginLeft: -theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
}));
