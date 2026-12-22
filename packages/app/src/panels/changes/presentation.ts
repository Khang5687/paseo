export function resolveChangesPresentation(input: {
  isTree: boolean;
  inlineDiff: boolean;
  isCompact: boolean;
  isNative: boolean;
  /** A file picked in the tree opens beside the chat, so the strip needs no diff of its own. */
  readsBeside: boolean;
}): "tree" | "diff" | "combined" {
  if (!input.isTree) return "diff";
  if (input.isCompact || input.inlineDiff) return "combined";
  return input.isNative && !input.readsBeside ? "combined" : "tree";
}
