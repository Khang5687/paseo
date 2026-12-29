import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import * as Clipboard from "expo-clipboard";
import Check from "lucide-react-native/icons/check";
import Copy from "lucide-react-native/icons/copy";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { mutedIconColorMapping } from "@/components/ui/icon-color";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";

/** The line height of a command's output. */
export function outputLineHeight(theme: { fontSize: { code: number } }): number {
  return Math.round(theme.fontSize.code * 1.45);
}

const COPIED_RESET_MS = 1500;
const MutedCopy = withUnistyles(Copy, mutedIconColorMapping);
const MutedCheck = withUnistyles(Check, mutedIconColorMapping);

/** Copies a command's output. Sits in the top right corner of its box, level with the first line. */
export function CopyOutputButton({ output }: { output: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const resetCopied = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetCopied.current), []);
  const copyOutput = useCallback(async () => {
    await Clipboard.setStringAsync(output);
    setCopied(true);
    clearTimeout(resetCopied.current);
    resetCopied.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  }, [output]);
  return (
    <View style={styles.corner}>
      <ToolbarButton
        label={copied ? t("codeRun.copied") : t("codeRun.copyOutput")}
        onPress={copyOutput}
        testID="code-run-copy-output"
      >
        {copied ? <MutedCheck size={14} /> : <MutedCopy size={14} />}
      </ToolbarButton>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // As tall as a one-line box, so the icon stands level with the first line at any button size.
  corner: {
    position: "absolute",
    top: 0,
    right: theme.spacing[1],
    height: outputLineHeight(theme) + theme.spacing[2] * 2,
    justifyContent: "center",
  },
}));
