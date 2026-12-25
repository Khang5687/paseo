import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Search from "lucide-react-native/icons/search";
import { withUnistyles } from "react-native-unistyles";
import type { TitleAction } from "@/components/headers/title-action";
import { controlSizingForLayout, TOUCH_ICON_SIZE } from "@/components/ui/control-geometry";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { useIsCompactFormFactor } from "@/constants/layout";
import { getIsElectron } from "@/constants/platform";
import { supportsHeaderTitleAction } from "@/constants/presentation";
import { openChatFind } from "./request";

const ThemedSearch = withUnistyles(Search);
const FIND_ICON = <ThemedSearch size={TOUCH_ICON_SIZE.xs} uniProps={mutedIconColorMapping} />;

/**
 * Find in the chat a header names, for touch. The desktop apps, Electron and GPUI, have none at
 * any width: their header drags the window, and Cmd+F is at hand.
 */
export function useChatFindTitleAction(
  chat: { serverId: string; agentId: string } | null,
): TitleAction | null {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const isTouch =
    supportsHeaderTitleAction && !getIsElectron() && controlSizingForLayout(isCompact) === "touch";
  return useMemo(
    () =>
      chat && isTouch
        ? {
            icon: FIND_ICON,
            label: t("chatMenu.find"),
            onPress: () => openChatFind(chat),
            testID: "workspace-header-find-in-chat",
          }
        : null,
    [chat, isTouch, t],
  );
}
