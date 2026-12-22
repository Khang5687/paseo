import { useCallback, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Image,
  PanResponder,
  Text,
  View,
  type AccessibilityActionEvent,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import PenLine from "lucide-react-native/icons/pen-line";
import X from "lucide-react-native/icons/x";
import { useAttachmentPreviewUrl } from "@/attachments/use-attachment-preview-url";
import type { AttachmentMetadata } from "@/attachments/types";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { SPACING } from "@/styles/theme";

/** Where the split starts: half of each picture. */
const START_SPLIT = 0.5;
/** How far one screen-reader swipe moves the split. */
const SPLIT_STEP = 0.1;
const SLIDER_ACTIONS = [{ name: "increment" }, { name: "decrement" }];

function clampSplit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Your marked shot over the agent's new one, split by a slider (docs/photo-edit.md, "After you
 * send"). Drag the knob, or tap anywhere on the pictures, to move the split; fully left shows only
 * the new shot.
 */
export function BeforeAfterView({
  before,
  afterUri,
  onClose,
  onMarkUp,
}: {
  before: AttachmentMetadata;
  afterUri: string;
  onClose: () => void;
  onMarkUp: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const rootStyle = useMemo(
    () => [styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }],
    [insets.bottom, insets.top],
  );
  return (
    <Modal transparent animationType="fade" statusBarTranslucent visible onRequestClose={onClose}>
      <View style={rootStyle} testID="markup-before-after">
        <View style={styles.header}>
          <Text style={styles.label}>{t("markup.before")}</Text>
          <Text style={styles.label}>{t("markup.after")}</Text>
        </View>
        <SplitStage before={before} afterUri={afterUri} />
        <View style={styles.footer}>
          <Button leftIcon={X} onPress={onClose} testID="markup-before-after-close">
            {t("common.actions.close")}
          </Button>
          {onMarkUp ? (
            <Button
              variant="default"
              leftIcon={PenLine}
              onPress={onMarkUp}
              testID="markup-before-after-mark-up"
            >
              {t("markup.markUp")}
            </Button>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

function SplitStage({
  before,
  afterUri,
}: {
  before: AttachmentMetadata;
  afterUri: string;
}): ReactElement {
  const { t } = useTranslation();
  const beforePreview = useAttachmentPreviewUrl(before);
  const beforeUri = beforePreview.status === "ready" ? beforePreview.url : null;
  const [width, setWidth] = useState(0);
  const [split, setSplit] = useState(START_SPLIT);
  const widthRef = useRef(0);
  const responder = useMemo(() => {
    const follow = (event: GestureResponderEvent) => {
      if (widthRef.current > 0) {
        setSplit(clampSplit(event.nativeEvent.locationX / widthRef.current));
      }
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: follow,
      onPanResponderMove: follow,
    });
  }, []);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    widthRef.current = event.nativeEvent.layout.width;
    setWidth(event.nativeEvent.layout.width);
  }, []);
  const handleAccessibilityAction = useCallback((event: AccessibilityActionEvent) => {
    const step = event.nativeEvent.actionName === "increment" ? SPLIT_STEP : -SPLIT_STEP;
    setSplit((current) => clampSplit(current + step));
  }, []);
  const percent = Math.round(split * 100);
  const accessibilityValue = useMemo(() => ({ min: 0, max: 100, now: percent }), [percent]);
  const splitX = Math.round(split * width);
  const afterSource = useMemo(() => ({ uri: afterUri }), [afterUri]);
  const beforeSource = useMemo(() => (beforeUri ? { uri: beforeUri } : null), [beforeUri]);
  const clipStyle = useMemo(() => [styles.beforeClip, { width: splitX }], [splitX]);
  const beforeStyle = useMemo(() => [styles.beforePicture, { width }], [width]);
  const dividerStyle = useMemo(() => [styles.divider, { left: splitX - 2 }], [splitX]);
  return (
    <View
      style={styles.stage}
      onLayout={handleLayout}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={t("markup.compareSlider")}
      accessibilityValue={accessibilityValue}
      accessibilityActions={SLIDER_ACTIONS}
      onAccessibilityAction={handleAccessibilityAction}
      testID="markup-before-after-stage"
      {...responder.panHandlers}
    >
      <Image source={afterSource} style={styles.picture} resizeMode="contain" />
      {beforeSource && width > 0 ? (
        <View pointerEvents="none" style={clipStyle}>
          <Image source={beforeSource} style={beforeStyle} resizeMode="contain" />
        </View>
      ) : null}
      {width > 0 ? (
        <View pointerEvents="none" style={dividerStyle}>
          <View style={styles.knob}>
            <Text style={styles.knobText}>⇄</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const KNOB = 36;

const styles = StyleSheet.create((theme) => ({
  root: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.94)",
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: SPACING[4],
    paddingVertical: SPACING[3],
  },
  label: {
    color: "#fff",
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  stage: {
    flex: 1,
    overflow: "hidden",
  },
  picture: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  beforeClip: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    overflow: "hidden",
  },
  beforePicture: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
  },
  divider: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 4,
    backgroundColor: "#fff",
    // A dark edge keeps the split visible on a white screenshot.
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "rgba(0,0,0,0.4)",
    alignItems: "center",
    justifyContent: "center",
  },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "rgba(0,0,0,0.4)",
    alignItems: "center",
    justifyContent: "center",
  },
  knobText: {
    color: "#000",
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
  },
  footer: {
    flexDirection: "row",
    justifyContent: "center",
    gap: SPACING[3],
    paddingVertical: SPACING[3],
  },
}));
