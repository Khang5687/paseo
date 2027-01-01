import { useCallback, useMemo, useState, type ReactNode } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Check from "lucide-react-native/icons/check";
import Copy from "lucide-react-native/icons/copy";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useRevealsWithoutHover } from "@/hooks/hover-reveal";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { findOutputCopies } from "./output-copies";
import { SelectOutputSheet } from "./select-output-sheet";
import { useCopied } from "./use-copied";

/**
 * The row under a command's output, for taking a part of it: its codes and addresses, and where
 * there is no mouse to select with, a way to open it for picking.
 */
export function OutputActions({ output, children }: { output: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const copies = useMemo(() => findOutputCopies(output), [output]);
  const offersSelect = useRevealsWithoutHover() && output.trim() !== "";
  // What was there when he opened it, so nothing moves while he picks.
  const [opened, setOpened] = useState<string | null>(null);
  const open = useCallback(() => setOpened(output), [output]);
  const close = useCallback(() => setOpened(null), []);
  if (copies.length === 0 && !offersSelect && !children) return null;
  const oneLink = copies.filter((copy) => copy.kind === "link").length === 1;
  return (
    <View style={styles.row} testID="code-run-output-actions">
      {copies.map(({ kind, text }) => (
        <CopyChip
          key={text}
          text={text}
          label={
            kind === "link" && oneLink
              ? t("codeRun.copyLink")
              : t("codeRun.copyText", { text: text.replace(/^https?:\/\//i, "") })
          }
          testID={`code-run-copy-${kind}`}
        />
      ))}
      {offersSelect ? (
        <Button
          variant="outline"
          onPress={open}
          style={styles.button}
          textStyle={styles.label}
          testID="code-run-select"
        >
          {t("codeRun.selectText")}
        </Button>
      ) : null}
      {children}
      {opened === null ? null : <SelectOutputSheet output={opened} onClose={close} />}
    </View>
  );
}

function CopyChip({ text, label, testID }: { text: string; label: string; testID: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useCopied();
  const copyText = useCallback(() => copy(text), [copy, text]);
  const [width, setWidth] = useState(0);
  const measure = useCallback(
    (event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width),
    [],
  );
  // "Copied" is shorter; the chip beside it must not move under his finger.
  const keptWidth = useMemo(
    () => (copied ? inlineUnistylesStyle({ minWidth: width }) : null),
    [copied, width],
  );
  return (
    <View style={styles.chip} onLayout={copied ? undefined : measure}>
      <Button
        variant="secondary"
        leftIcon={copied ? Check : Copy}
        numberOfLines={1}
        accessibilityLabel={copied ? t("codeRun.copied") : label}
        onPress={copyText}
        style={[styles.button, keptWidth]}
        textStyle={styles.label}
        testID={testID}
      >
        {copied ? t("codeRun.copied") : label}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  // A long address ends in dots instead of leaving the card.
  chip: {
    maxWidth: "100%",
  },
  button: {
    paddingHorizontal: theme.spacing[3],
  },
  // As small as the card's other buttons, with the height a finger needs.
  label: {
    flexShrink: 1,
    fontSize: theme.fontSize.sm,
  },
}));
