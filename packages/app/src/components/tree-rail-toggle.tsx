import { useTranslation } from "react-i18next";
import { isWeb } from "@/constants/platform";
import FolderTree from "lucide-react-native/icons/folder-tree";
import { withUnistyles } from "react-native-unistyles";
import { paneContentToolbarIconSize, ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { extraMutedIconColorMapping } from "@/components/ui/icon-button-chrome";

const ThemedFolderTree = withUnistyles(FolderTree);
/**
 * Opens and closes a `TreeRail`. Every panel that owns a tree rail uses this one
 * button so the affordance reads the same wherever the rail appears; only the
 * flag it drives is per-panel.
 */
export function TreeRailToggle({
  visible,
  testID,
  onToggle,
}: {
  visible: boolean;
  testID: string;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const label = t(visible ? "workspace.tree.hideFolderTree" : "workspace.tree.showFolderTree");
  // The web reads an open rail as a pressed toggle button: `aria-selected` is not allowed on a
  // button. Native keeps the selected state ToolbarButton sets, which screen readers announce.
  return (
    <ToolbarButton
      label={label}
      selected={visible}
      aria-pressed={isWeb ? visible : undefined}
      testID={testID}
      onPress={onToggle}
    >
      <ThemedFolderTree
        size={paneContentToolbarIconSize(false)}
        uniProps={extraMutedIconColorMapping}
      />
    </ToolbarButton>
  );
}
