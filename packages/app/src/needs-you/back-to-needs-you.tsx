import type { ReactElement } from "react";
import { useIsFocused } from "expo-router/react-navigation";
import Inbox from "lucide-react-native/icons/inbox";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import { BackToPageButton } from "@/components/headers/back-to-page-button";
import { useAndroidBack } from "@/components/picture-stage";
import { controlIconSize } from "@/components/ui/control-geometry";
import { goBack } from "@/navigation/visit-history/go";
import { isRightAfterNeedsYou } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { useNeedsYouLeftFor } from "./open";
import type { Theme } from "@/styles/theme";

const ThemedInbox = withUnistyles(Inbox);
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const NEEDS_YOU_ICON = <ThemedInbox size={controlIconSize.sm} uniProps={foregroundMapping} />;

interface OpenedChat {
  serverId: string;
  workspaceId: string;
}

/** Needs you opened this chat, and he has been nowhere else since. */
export function useCameFromNeedsYou({ serverId, workspaceId }: OpenedChat): boolean {
  const pageLeftForIt = useNeedsYouLeftFor(
    (state) => state.leftFor === `${serverId}:${workspaceId}`,
  );
  const isPlaceBefore = useVisitStore((visits) =>
    isRightAfterNeedsYou(visits, { serverId, workspaceId }),
  );
  return pageLeftForIt && isPlaceBefore;
}

/**
 * Android's Back in a chat Needs you opened. The chat took the page off the stack, so Back alone
 * would leave the app. Render it before the workspace's content, like `BackToBoardPress`.
 */
export function BackToNeedsYouPress({
  isFocused,
  ...chat
}: OpenedChat & {
  /** This workspace is the one shown; the others stay mounted. */
  isFocused: boolean;
}): null {
  const isScreenFocused = useIsFocused();
  const cameFrom = useCameFromNeedsYou(chat);
  useAndroidBack(isFocused && isScreenFocused && cameFrom, goBack);
  return null;
}

/** The phone's Back to Needs you. A wide header has the Back arrow for it. */
export function BackToNeedsYouButton(chat: OpenedChat): ReactElement | null {
  const { t } = useTranslation();
  if (!useCameFromNeedsYou(chat)) return null;
  return (
    <BackToPageButton
      icon={NEEDS_YOU_ICON}
      label={`${t("common.actions.back")}: ${t("needsYou.title")}`}
      onPress={goBack}
      testID="workspace-back-to-needs-you"
    />
  );
}
