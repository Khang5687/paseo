import { describeWorkspaceFilePath } from "@/command-center/workspace-file-search-model";
import type { AutocompleteOption } from "@/components/ui/autocomplete";

/**
 * A file or folder in the @ list: its name on the row and its folder below, so a long path never
 * cuts off the name he looks for.
 */
export function fileMentionOption(entry: {
  path: string;
  kind: "file" | "directory";
}): AutocompleteOption {
  const { name, directory } = describeWorkspaceFilePath(entry.path);
  return {
    id: `${entry.kind}:${entry.path}`,
    label: name,
    icon: entry.kind,
    sourcePath: directory || undefined,
  };
}
