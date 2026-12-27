import CircleX from "lucide-react-native/icons/circle-x";
import Info from "lucide-react-native/icons/info";
import X from "lucide-react-native/icons/x";
import { useCallback, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { PILL_ICON_SIZE, pillStyles } from "@/components/ui/pill";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useTouchSlop, type TouchSlop } from "@/components/ui/touch-slop";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { usePillLook } from "./pill-styles";
import { COMPOSER_STATUS_LINE_SLOP } from "./status-line";

const ThemedCircleX = withUnistyles(CircleX);
const ThemedInfo = withUnistyles(Info);
const ThemedX = withUnistyles(X);
const dangerIconMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });

/** Half the gap between the buttons at each side, so they never overlap. */
const ACTION_SLOP: TouchSlop = { ...COMPOSER_STATUS_LINE_SLOP, left: 8, right: 8 };

/**
 * One line above the message box, in the look of the pills there: an error the chat does not show,
 * or what the box waits for. A press on its words shows all of them.
 */
export function ComposerNotice({
  kind,
  text,
  onRetry,
  retryTestID = "composer-retry-send",
  onDismiss,
  dismissTestID = "composer-error-dismiss",
}: {
  kind: "error" | "progress";
  text: string;
  onRetry?: () => void;
  retryTestID?: string;
  onDismiss?: () => void;
  dismissTestID?: string;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const look = usePillLook(isCompact);
  const [openText, setOpenText] = useState<string | null>(null);
  const isOpen = openText === text;
  const toggle = useCallback(() => setOpenText(isOpen ? null : text), [isOpen, text]);
  const isError = kind === "error";
  return (
    <View style={[look.body, styles.line, isCompact && styles.lineCompact]}>
      <View
        style={styles.message}
        testID={isError ? "composer-error" : "composer-send-progress"}
        // Progress is read out politely; an error cuts in.
        role={isError ? "alert" : "status"}
        accessibilityLiveRegion={isError ? "assertive" : "polite"}
      >
        <View style={styles.icon}>
          {isError ? (
            <ThemedCircleX size={PILL_ICON_SIZE} uniProps={dangerIconMapping} />
          ) : (
            <ThemedInfo size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />
          )}
        </View>
        <Text
          style={[look.label, styles.text]}
          numberOfLines={isOpen ? undefined : 1}
          onPress={toggle}
        >
          {text}
        </Text>
      </View>
      {onRetry ? (
        <NoticeButton onPress={onRetry} testID={retryTestID} label={t("common.actions.retry")}>
          <Text style={styles.action}>{t("common.actions.retry")}</Text>
        </NoticeButton>
      ) : null}
      {onDismiss ? (
        <NoticeButton
          onPress={onDismiss}
          testID={dismissTestID}
          label={t("common.actions.dismiss")}
        >
          <ThemedX size={PILL_ICON_SIZE} uniProps={mutedIconColorMapping} />
        </NoticeButton>
      ) : null}
    </View>
  );
}

function NoticeButton({
  onPress,
  testID,
  label,
  children,
}: {
  onPress: () => void;
  testID: string;
  label: string;
  children: ReactNode;
}) {
  const slop = useTouchSlop(ACTION_SLOP);
  return (
    <PressHighlight
      onPress={onPress}
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={slop.hitSlop}
      style={styles.button}
      highlightStyle={pillStyles.bodyActive}
    >
      {slop.area}
      {children}
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: { gap: theme.spacing[4] },
  // As close to the box as the line of pills above it.
  lineCompact: { marginBottom: -theme.spacing[2] },
  message: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  icon: { flexShrink: 0 },
  // Without the floor, one long word would push the line over its buttons on the web.
  text: { flexShrink: 1, minWidth: 0 },
  button: {
    flexShrink: 0,
    alignSelf: "stretch",
    minWidth: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  action: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
}));
