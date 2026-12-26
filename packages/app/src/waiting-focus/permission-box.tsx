import { useMemo, useRef, type ReactElement, type ReactNode } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useEnclosingPaneFocus } from "@/panels/pane-context";
import { containsFocus } from "./contains-focus";
import { useWaitingBox } from "./index";

/** The keyboard ring in public/index.html. */
const BOX_DATASET = { waitingBox: "true" };

/**
 * A permission, plan or question box in the chat that the keyboard can go to. The box takes the
 * focus and never its Allow button, so an Enter he is still holding answers nothing; Tab goes on
 * to the buttons.
 */
export function WaitingPermissionBox({
  serverId,
  agentId,
  isNext,
  children,
}: {
  serverId: string;
  agentId: string;
  /** Whether it is the first of the chat's boxes, the one the keyboard goes to. */
  isNext: boolean;
  children: ReactNode;
}): ReactElement {
  const { t } = useTranslation();
  const ref = useRef<View>(null);
  const isInteractive = useEnclosingPaneFocus()?.isInteractive ?? false;
  const box = useMemo(
    () =>
      isInteractive && isNext
        ? {
            serverId,
            agentId,
            kind: "permission" as const,
            focus: () => ref.current?.focus(),
            hasFocus: () => containsFocus(ref.current),
          }
        : null,
    [agentId, isInteractive, isNext, serverId],
  );
  useWaitingBox(box);
  return (
    <View
      ref={ref}
      role="group"
      tabIndex={-1}
      dataSet={BOX_DATASET}
      aria-label={t("agentStream.permission.question")}
      style={styles.box}
      testID="waiting-permission-box"
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The ring's corners.
  box: {
    borderRadius: theme.borderRadius.lg,
  },
}));
