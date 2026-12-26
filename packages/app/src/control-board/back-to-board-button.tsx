import type { ReactElement } from "react";
import { withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import Joystick from "lucide-react-native/icons/joystick";
import { BackToPageButton } from "@/components/headers/back-to-page-button";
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
export function useCameFromBoard(serverId: string, workspaceId: string): boolean {
  const boardLeftForIt = useBoardPlace((state) => state.leftFor === `${serverId}:${workspaceId}`);
  const cameFromNeedsYou = useCameFromNeedsYou({ serverId, workspaceId });
  return boardLeftForIt && !cameFromNeedsYou;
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
