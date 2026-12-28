import type { ReactNode } from "react";
import { StyleSheet } from "react-native-unistyles";
import { StillView } from "@/components/still-view";
import { useIsCompactFormFactor } from "@/constants/layout";
import { MARKDOWN_BLOCK_GAP, MARKDOWN_LIST_ITEM_GAP } from "@/styles/density";

/** One of the views of a `MarkdownBlockStack`. */
export function MarkdownStackItem({
  continuesList,
  children,
}: {
  /** The item above ends inside the list this one goes on with. */
  continuesList: boolean;
  children: ReactNode;
}) {
  const isCompact = useIsCompactFormFactor();
  const nextListItem = isCompact ? styles.nextListItemCompact : styles.nextListItemWide;
  return <StillView style={continuesList && nextListItem}>{children}</StillView>;
}

const styles = StyleSheet.create({
  nextListItemCompact: { marginTop: MARKDOWN_LIST_ITEM_GAP - MARKDOWN_BLOCK_GAP.compact },
  nextListItemWide: { marginTop: MARKDOWN_LIST_ITEM_GAP - MARKDOWN_BLOCK_GAP.wide },
});
