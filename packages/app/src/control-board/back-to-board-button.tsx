import type { ReactElement } from "react";
import { withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Joystick from "lucide-react-native/icons/joystick";
import { useIsFocused } from "expo-router/react-navigation";
import { BackToPageButton } from "@/components/headers/back-to-page-button";
import { useAndroidBack } from "@/components/picture-stage";
import { Button } from "@/components/ui/button";
import { controlIconSize } from "@/components/ui/control-geometry";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useCameFromNeedsYou } from "@/needs-you/back-to-needs-you";
import type { Theme } from "@/styles/theme";
import { useOpenBoard } from "./open";
import { useBoardPlace } from "./place-store";

const ThemedJoystick = withUnistyles(Joystick);
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const BOARD_ICON = <ThemedJoystick size={controlIconSize.sm} uniProps={foregroundMapping} />;

/** False when he opened the chat again since, from Needs you: then the way back is that page. */
function useCameFromBoard(serverId: string, workspaceId: string): boolean {
  const boardLeftForIt = useBoardPlace((state) => state.leftFor === `${serverId}:${workspaceId}`);
  const cameFromNeedsYou = useCameFromNeedsYou({ serverId, workspaceId });
  return boardLeftForIt && !cameFromNeedsYou;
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

/** In a chat's header after the board opened that chat: back to the same round. */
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
  if (isCompact) {
    return (
      <BackToPageButton
        icon={BOARD_ICON}
        label={t("board.backToBoard")}
        onPress={openBoard}
        testID="workspace-back-to-board"
      />
    );
  }
  return (
    <Button
      variant="secondary"
      size="sm"
      leftIcon={ArrowLeft}
      onPress={openBoard}
      accessibilityLabel={t("board.backToBoard")}
      testID="workspace-back-to-board"
    >
      {t("board.title")}
    </Button>
  );
}
