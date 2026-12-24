import { AppearanceText as Text } from "@/appearance/text";
import { useCallback, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  SYNTAX_THEME_OPTIONS,
  type SyntaxThemeId,
  type SyntaxThemeOption,
} from "@getpaseo/highlight/themes";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { ThemePicker } from "@/appearance/theme-picker";
import { SavedTextInput } from "@/components/settings/saved-text-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  MAX_CODE_FONT_SIZE,
  MAX_CONTENT_FONT_SIZE,
  MAX_UI_BASE_FONT_SIZE,
  MIN_CODE_FONT_SIZE,
  MIN_CONTENT_FONT_SIZE,
  MIN_UI_BASE_FONT_SIZE,
  parseClampedFontSize,
  sanitizeFontFamily,
  useAppSettings,
  type AppSettings,
  type ContentWidthPreset,
  type SidebarShortcutsStyle,
} from "@/hooks/use-settings";
import { DEFAULT_MONO_FONT_STACK, DEFAULT_UI_FONT_STACK } from "@/styles/theme";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { settingsStyles } from "@/styles/settings";
import { AppearancePreview } from "./appearance-preview";
import { BackgroundSection } from "./background/background-section";
import { ComfortSection } from "./comfort-section";
import { DotColorsSection } from "./dot-colors-section";

// Platform default stacks can be the bare native tokens ("normal"/"monospace");
// those read as a bug, so show a human label in the placeholder instead.
const BARE_DEFAULT_STACKS: ReadonlySet<string> = new Set(["normal", "monospace"]);

function resolveDefaultStackPlaceholder(t: TFunction, stack: string): string {
  return BARE_DEFAULT_STACKS.has(stack) ? t("settings.appearance.fonts.systemDefault") : stack;
}

// Local size string (digits only) -> preview override number. Empty/invalid
// yields undefined so the preview falls back to the committed theme value.
function sizeDraftToOverride(value: string): number | undefined {
  if (value.length === 0) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

// ---------------------------------------------------------------------------
// Fonts: family text fields + numeric size fields (commit on blur/submit)
// ---------------------------------------------------------------------------

interface FontRowProps {
  title: string;
  hint: string;
  accessibilityLabel: string;
  onShow?: (value: string) => void;
}

function FontFamilyRow({
  title,
  hint,
  accessibilityLabel,
  placeholder,
  saved,
  onSave,
  onShow,
}: FontRowProps & { placeholder: string; saved: string; onSave: (family: string) => void }) {
  return (
    <SettingsRow label={title} hint={hint} controlLayout="fill">
      <SavedTextInput
        saved={saved}
        accept={sanitizeFontFamily}
        onSave={onSave}
        onShow={onShow}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        inputStyle={styles.fontFamilyInput}
        accessibilityLabel={accessibilityLabel}
      />
    </SettingsRow>
  );
}

function FontSizeRow({
  title,
  hint,
  accessibilityLabel,
  saved,
  min,
  max,
  onSave,
  onShow,
}: FontRowProps & { saved: number; min: number; max: number; onSave: (size: number) => void }) {
  const accept = useCallback(
    (typed: string) => {
      const size = parseClampedFontSize(typed.replace(/[^\d]/g, ""), { min, max });
      return size === null ? null : String(size);
    },
    [max, min],
  );
  const handleSave = useCallback((size: string) => onSave(Number(size)), [onSave]);
  return (
    <SettingsRow label={title} hint={hint}>
      <View style={styles.sizeField}>
        <SavedTextInput
          saved={String(saved)}
          accept={accept}
          onSave={handleSave}
          onShow={onShow}
          keyboardType="number-pad"
          inputMode="numeric"
          selectTextOnFocus
          frameStyle={styles.sizeFrame}
          inputStyle={styles.sizeInput}
          accessibilityLabel={accessibilityLabel}
        />
        <Text style={styles.unit}>px</Text>
      </View>
    </SettingsRow>
  );
}

// ---------------------------------------------------------------------------
function ContentWidthRow({
  value,
  onChange,
}: {
  value: AppSettings["contentWidth"];
  onChange: (value: ContentWidthPreset) => void;
}) {
  const { t } = useTranslation();
  const options = useMemo(
    () => [
      { value: "default" as const, label: t("settings.appearance.layout.contentWidthDefault") },
      { value: "wide" as const, label: t("settings.appearance.layout.contentWidthWide") },
      { value: "full" as const, label: t("settings.appearance.layout.contentWidthFull") },
    ],
    [t],
  );

  return (
    <SettingsRow
      label={t("settings.appearance.layout.contentWidth")}
      hint={
        typeof value === "number"
          ? t("settings.appearance.layout.contentWidthCustom", { width: value })
          : t("settings.appearance.layout.contentWidthHint")
      }
    >
      <SegmentedControl<ContentWidthPreset>
        testID="content-width-options"
        value={typeof value === "number" ? null : value}
        onValueChange={onChange}
        options={options}
      />
    </SettingsRow>
  );
}

/** Fork (owner Q588): the wide sidebar's shortcuts as one row of icons or a row each. */
function SidebarShortcutsRow({
  value,
  onChange,
}: {
  value: SidebarShortcutsStyle;
  onChange: (value: SidebarShortcutsStyle) => void;
}) {
  const { t } = useTranslation();
  const options = useMemo(
    () => [
      { value: "list" as const, label: t("settings.appearance.layout.sidebarShortcutsList") },
      { value: "icons" as const, label: t("settings.appearance.layout.sidebarShortcutsIcons") },
    ],
    [t],
  );

  return (
    <SettingsRow
      label={t("settings.appearance.layout.sidebarShortcuts")}
      hint={t("settings.appearance.layout.sidebarShortcutsHint")}
    >
      <SegmentedControl<SidebarShortcutsStyle>
        testID="sidebar-shortcuts-options"
        value={value}
        onValueChange={onChange}
        options={options}
      />
    </SettingsRow>
  );
}

// ---------------------------------------------------------------------------
// Syntax highlight theme picker (commits immediately)
// ---------------------------------------------------------------------------

function syntaxLabelForId(id: SyntaxThemeId): string {
  const option = SYNTAX_THEME_OPTIONS.find((entry) => entry.id === id);
  return option ? option.label : id;
}

interface SyntaxMenuItemProps {
  option: SyntaxThemeOption;
  selected: boolean;
  onChange: (id: SyntaxThemeId) => void;
}

function SyntaxMenuItem({ option, selected, onChange }: SyntaxMenuItemProps) {
  const handleSelect = useCallback(() => {
    onChange(option.id);
  }, [onChange, option.id]);
  return (
    <DropdownMenuItem selected={selected} onSelect={handleSelect}>
      {option.label}
    </DropdownMenuItem>
  );
}

interface SyntaxRowProps {
  value: SyntaxThemeId;
  onChange: (id: SyntaxThemeId) => void;
}

function SyntaxRow({ value, onChange }: SyntaxRowProps) {
  const { t } = useTranslation();
  const selectedLabel = syntaxLabelForId(value);
  return (
    <SettingsRow
      label={t("settings.appearance.syntax.highlightTheme")}
      hint={t("settings.appearance.syntax.highlightThemeHint")}
    >
      <DropdownMenu>
        <DropdownTrigger
          accessibilityLabel={t("settings.appearance.syntax.highlightThemeAccessibility", {
            value: selectedLabel,
          })}
        >
          {selectedLabel}
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end" width={200}>
          {SYNTAX_THEME_OPTIONS.map((option) => (
            <SyntaxMenuItem
              key={option.id}
              option={option}
              selected={value === option.id}
              onChange={onChange}
            />
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function AppearanceSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();
  const showInterfaceFontFamilyRow = !isNative;
  const isCompact = useIsCompactFormFactor();
  const uiFontPlaceholder = resolveDefaultStackPlaceholder(t, DEFAULT_UI_FONT_STACK);
  const monoFontPlaceholder = resolveDefaultStackPlaceholder(t, DEFAULT_MONO_FONT_STACK);

  // What the preview draws while he types, before the field saves it.
  const [monoFontDraft, setMonoFontDraft] = useState(settings.monoFontFamily);
  const [contentSizeDraft, setContentSizeDraft] = useState(String(settings.contentFontSize));
  const [codeSizeDraft, setCodeSizeDraft] = useState(String(settings.codeFontSize));

  const handleContentWidthChange = useCallback(
    (contentWidth: ContentWidthPreset) => {
      void updateSettings({ contentWidth });
    },
    [updateSettings],
  );

  const handleSidebarShortcutsChange = useCallback(
    (sidebarShortcutsStyle: SidebarShortcutsStyle) => {
      void updateSettings({ sidebarShortcutsStyle });
    },
    [updateSettings],
  );

  const handleSyntaxThemeChange = useCallback(
    (syntaxTheme: SyntaxThemeId) => {
      void updateSettings({ syntaxTheme });
    },
    [updateSettings],
  );

  const handleUiFontSave = useCallback(
    (uiFontFamily: string) => void updateSettings({ uiFontFamily }),
    [updateSettings],
  );
  const handleMonoFontSave = useCallback(
    (monoFontFamily: string) => void updateSettings({ monoFontFamily }),
    [updateSettings],
  );
  const handleUiBaseSizeSave = useCallback(
    (uiBaseFontSize: number) => void updateSettings({ uiBaseFontSize }),
    [updateSettings],
  );
  const handleContentSizeSave = useCallback(
    (contentFontSize: number) => void updateSettings({ contentFontSize }),
    [updateSettings],
  );
  const handleCodeSizeSave = useCallback(
    (codeFontSize: number) => void updateSettings({ codeFontSize }),
    [updateSettings],
  );

  // Live-while-typing: the in-progress drafts drive the preview without
  // committing to the global theme. Empty/invalid fields fall back to the
  // theme value inside the preview.
  const previewOverrides = useMemo(
    () => ({
      contentFontSize: sizeDraftToOverride(contentSizeDraft),
      monoFontFamily: monoFontDraft,
      codeFontSize: sizeDraftToOverride(codeSizeDraft),
    }),
    [codeSizeDraft, contentSizeDraft, monoFontDraft],
  );

  return (
    <View>
      <ComfortSection />
      <SettingsSection title={t("settings.appearance.theme.title")}>
        <View style={[settingsStyles.card, styles.themeCard]}>
          <ThemePicker />
        </View>
      </SettingsSection>
      <DotColorsSection />
      <BackgroundSection />
      <SettingsSection title={t("settings.appearance.fonts.title")}>
        <SettingsCard>
          {showInterfaceFontFamilyRow ? (
            <FontFamilyRow
              title={t("settings.appearance.fonts.interfaceFont")}
              hint={t("settings.appearance.fonts.interfaceFontHint")}
              accessibilityLabel={t("settings.appearance.fonts.interfaceFontAccessibility")}
              placeholder={uiFontPlaceholder}
              saved={settings.uiFontFamily}
              onSave={handleUiFontSave}
            />
          ) : null}
          <FontSizeRow
            title={t("settings.appearance.fonts.interfaceSize")}
            hint={t("settings.appearance.fonts.interfaceSizeHint")}
            accessibilityLabel={t("settings.appearance.fonts.interfaceSizeAccessibility")}
            saved={settings.uiBaseFontSize}
            min={MIN_UI_BASE_FONT_SIZE}
            max={MAX_UI_BASE_FONT_SIZE}
            onSave={handleUiBaseSizeSave}
          />
          <FontSizeRow
            title={t("settings.appearance.fonts.contentSize")}
            hint={t("settings.appearance.fonts.contentSizeHint")}
            accessibilityLabel={t("settings.appearance.fonts.contentSizeAccessibility")}
            saved={settings.contentFontSize}
            min={MIN_CONTENT_FONT_SIZE}
            max={MAX_CONTENT_FONT_SIZE}
            onSave={handleContentSizeSave}
            onShow={setContentSizeDraft}
          />
          <FontFamilyRow
            title={t("settings.appearance.fonts.codeFont")}
            hint={t("settings.appearance.fonts.codeFontHint")}
            accessibilityLabel={t("settings.appearance.fonts.codeFontAccessibility")}
            placeholder={monoFontPlaceholder}
            saved={settings.monoFontFamily}
            onSave={handleMonoFontSave}
            onShow={setMonoFontDraft}
          />
          <FontSizeRow
            title={t("settings.appearance.fonts.codeSize")}
            hint={t("settings.appearance.fonts.codeSizeHint")}
            accessibilityLabel={t("settings.appearance.fonts.codeSizeAccessibility")}
            saved={settings.codeFontSize}
            min={MIN_CODE_FONT_SIZE}
            max={MAX_CODE_FONT_SIZE}
            onSave={handleCodeSizeSave}
            onShow={setCodeSizeDraft}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("settings.appearance.layout.title")}>
        <SettingsCard>
          <ContentWidthRow value={settings.contentWidth} onChange={handleContentWidthChange} />
          {/* The phone keeps its own icon row; this row is for wide screens only. */}
          {isCompact ? null : (
            <SidebarShortcutsRow
              value={settings.sidebarShortcutsStyle}
              onChange={handleSidebarShortcutsChange}
            />
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title={t("settings.appearance.syntax.title")}>
        <SettingsCard>
          <SyntaxRow value={settings.syntaxTheme} onChange={handleSyntaxThemeChange} />
        </SettingsCard>
        <View style={styles.preview}>
          <AppearancePreview overrides={previewOverrides} />
        </View>
      </SettingsSection>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  preview: {
    marginTop: theme.spacing[4],
  },
  themeCard: {
    padding: theme.spacing[3],
  },
  fontFamilyInput: {
    textAlign: "left",
  },
  sizeField: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sizeFrame: {
    width: 64,
  },
  sizeInput: {
    textAlign: "right",
  },
  unit: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
