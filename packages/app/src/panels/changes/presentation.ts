import { opensSupportingViewsInWorkspace } from "@/constants/presentation";

export function supportingViewsBelongInExplorer(input: {
  isCompact: boolean;
  opensSupportingViewsInWorkspace?: boolean;
}): boolean {
  return (
    input.isCompact || !(input.opensSupportingViewsInWorkspace ?? opensSupportingViewsInWorkspace)
  );
}

export function resolveChangesPresentation(input: {
  isTree: boolean;
  inlineDiff: boolean;
  isCompact: boolean;
  opensSupportingViewsInWorkspace: boolean;
  /** A file picked in the tree opens beside the chat, so the strip needs no diff of its own. */
  readsBeside: boolean;
}): "tree" | "diff" | "combined" {
  if (!input.isTree) return "diff";
  if (input.isCompact || input.inlineDiff) return "combined";
  return input.opensSupportingViewsInWorkspace || input.readsBeside ? "tree" : "combined";
}
