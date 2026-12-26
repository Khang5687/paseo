import type { ReactElement } from "react";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Joystick from "lucide-react-native/icons/joystick";
import { useIsFocused } from "expo-router/react-navigation";
import { useAndroidBack } from "@/components/picture-stage";
import { Button } from "@/components/ui/button";
import { controlIconSize } from "@/components/ui/control-geometry";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { useOpenBoard } from "./open";
import { useBoardPlace } from "./place-store";

const ThemedJoystick = withUnistyles(Joystick);
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const BOARD_ICON = <ThemedJoystick size={controlIconSize.sm} uniProps={foregroundMapping} />;

function useCameFromBoard(serverId: string, workspaceId: string): boolean {
  return useBoardPlace((state) => state.leftFor === `${serverId}:${workspaceId}`);
}

/**
 * Android's Back in a chat the board opened does what the header's Board key does; the workspace
 * replaced the board's screen, so Back alone would leave the app. Render it before the workspace's
 * content: a sheet or the explorer still open there then takes the press first.
 */
export function BackToBoardPress({
  serverId,
  workspaceId,
  isFocused,
}: {
  serverId: string;
  workspaceId: string;
  /** This workspace is the one shown; the others stay mounted. */
  isFocused: boolean;
}): null {
  const isScreenFocused = useIsFocused();
  const cameFromBoard = useCameFromBoard(serverId, workspaceId);
  useAndroidBack(isFocused && isScreenFocused && cameFromBoard, useOpenBoard());
  return null;
}

/**
 * In a chat's header after the board opened that chat: back to the same round. A phone's header
 * needs its width for the chat's title, so there the board's own icon stands in for its name.
 */
export function BackToBoardButton({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const cameFromBoard = useCameFromBoard(serverId, workspaceId);
  const openBoard = useOpenBoard();
  if (!cameFromBoard) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon={ArrowLeft}
      trailing={isCompact ? BOARD_ICON : undefined}
      onPress={openBoard}
      style={isCompact ? styles.compact : undefined}
      accessibilityLabel={t("board.backToBoard")}
      testID="workspace-back-to-board"
    >
      {isCompact ? undefined : t("board.title")}
    </Button>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Two icons, so wider than the square of a one-icon button.
  compact: {
    width: "auto",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
}));
