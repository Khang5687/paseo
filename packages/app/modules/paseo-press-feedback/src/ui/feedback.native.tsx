import { requireNativeView } from "expo";
import { useContext, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { SettledPanelContext } from "@/mobile-panels/settled-panel";
import { withUnistyles } from "react-native-unistyles";
import { View, StyleSheet, type ViewProps } from "react-native";

export interface RowFeedbackHandle {
  acknowledge(): Promise<void>;
}
interface FeedbackProps extends ViewProps {
  ref?: Ref<RowFeedbackHandle>;
  resetKey: string;
  tint?: string;
  radius?: number;
}
const NativeFeedback = withUnistyles(requireNativeView<FeedbackProps>("PaseoPressFeedback"));
const mapTheme = (theme: import("@/styles/theme").Theme) => ({
  tint: theme.colors.interactionHighlight,
  radius: theme.borderRadius.lg,
});
export function RowFeedback({
  ref,
  selected,
}: {
  ref?: Ref<RowFeedbackHandle>;
  selected: boolean;
}) {
  const native = useRef<RowFeedbackHandle>(null);
  const settledPanel = useContext(SettledPanelContext);
  const stopWaiting = useRef<(() => void) | null>(null);
  const [resetRevision, setResetRevision] = useState(0);
  useEffect(() => () => stopWaiting.current?.(), []);
  useImperativeHandle(
    ref,
    () => ({
      async acknowledge() {
        // Only a pressed row waits for the panels to settle. With every row listening, each open
        // and close of the drawer rendered all of them.
        stopWaiting.current?.();
        const stop = settledPanel.subscribe(({ revision }) => {
          stop();
          setResetRevision(revision);
        });
        stopWaiting.current = stop;
        await native.current?.acknowledge();
      },
    }),
    [settledPanel],
  );
  // Reset after motion. Updating a row during the slide stalls Fabric commits.
  const resetKey = `${selected}:${resetRevision}`;
  return (
    <View pointerEvents="none" style={styles.overlay}>
      <NativeFeedback
        ref={native}
        resetKey={resetKey}
        pointerEvents="none"
        style={styles.fill}
        uniProps={mapTheme}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  fill: { flex: 1 },
});
