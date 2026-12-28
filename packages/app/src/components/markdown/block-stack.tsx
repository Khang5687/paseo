import { type ReactNode, useMemo } from "react";
import { StyleSheet } from "react-native-unistyles";
import { markdownCopyImageSourcesDataSet } from "@/assistant-selection-copy/markup";
import { useIsCompactFormFactor } from "@/constants/layout";
import { StillView } from "@/components/still-view";
import { isWeb } from "@/constants/platform";
import { MARKDOWN_BLOCK_GAP } from "@/styles/density";

/** Stacks Markdown blocks rendered as separate views with the same gap the text puts between its blocks. */
export function MarkdownBlockStack({
  imageSources,
  children,
}: {
  imageSources?: Record<string, string>;
  children: ReactNode;
}) {
  const isCompact = useIsCompactFormFactor();
  const dataSet = useMemo(
    () => (isWeb && imageSources ? markdownCopyImageSourcesDataSet(imageSources) : undefined),
    [imageSources],
  );
  return (
    <StillView style={isCompact ? styles.stackCompact : styles.stackWide} dataSet={dataSet}>
      {children}
    </StillView>
  );
}

const styles = StyleSheet.create({
  stackCompact: { gap: MARKDOWN_BLOCK_GAP.compact },
  stackWide: { gap: MARKDOWN_BLOCK_GAP.wide },
});
