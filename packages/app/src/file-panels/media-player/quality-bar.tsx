import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { PaneContentToolbar } from "@/components/ui/pane-content-toolbar";
import type { QualityMode, QualityState } from "./quality";

const MODES: readonly QualityMode[] = ["auto", "full", "small"];

/** Names what plays now, and lets the user choose it. */
export function QualityBar({
  quality,
  onChoose,
}: {
  quality: QualityState;
  onChoose: (mode: QualityMode) => void;
}) {
  const { t } = useTranslation();
  const playing = t(`panels.file.quality.${quality.playing}`);
  const label =
    quality.mode === "auto" ? t("panels.file.quality.autoPlaying", { playing }) : playing;
  return (
    <PaneContentToolbar style={styles.bar}>
      <DropdownMenu>
        <DropdownTrigger
          size="sm"
          hug
          accessibilityRole="button"
          accessibilityLabel={`${t("panels.file.quality.label")}: ${label}`}
          testID="video-quality"
        >
          {label}
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end" width={260}>
          {MODES.map((mode) => (
            <QualityItem
              key={mode}
              mode={mode}
              selected={mode === quality.mode}
              onChoose={onChoose}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </PaneContentToolbar>
  );
}

function QualityItem({
  mode,
  selected,
  onChoose,
}: {
  mode: QualityMode;
  selected: boolean;
  onChoose: (mode: QualityMode) => void;
}) {
  const { t } = useTranslation();
  const handleSelect = useCallback(() => onChoose(mode), [mode, onChoose]);
  return (
    <DropdownMenuItem
      selected={selected}
      onSelect={handleSelect}
      description={t(`panels.file.quality.${mode}Description`)}
      testID={`video-quality-${mode}`}
    >
      {t(`panels.file.quality.${mode}`)}
    </DropdownMenuItem>
  );
}

const styles = StyleSheet.create((theme) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: theme.spacing[3],
  },
}));
