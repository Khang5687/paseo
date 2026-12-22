import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import { Button } from "@/components/ui/button";
import { useOpenBoard } from "./open";
import { useBoardPlace } from "./place-store";

/** In a chat's header after the board opened that chat: back to the same round. */
export function BackToBoardButton({
  serverId,
  workspaceId,
}: {
  serverId: string;
  workspaceId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const cameFromBoard = useBoardPlace((state) => state.leftFor === `${serverId}:${workspaceId}`);
  const openBoard = useOpenBoard();
  if (!cameFromBoard) return null;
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
